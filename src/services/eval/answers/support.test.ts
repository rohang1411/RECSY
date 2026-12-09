/**
 * Tests for the answer judge, support measures and judge validation.
 *
 * Contents: sentence preparation and prompt building, judge output parsing, the resumable judging loop with a fake
 * judge, ratio bootstrap, judge agreement and validation kappa.
 *
 * Notes: Plan 35 WP-12. Counts are worked out by hand in the comments. The fake judge returns fixed JSON, so no
 * network or model is involved.
 *
 * Used by: Vitest.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CallBudget } from '../private-store/call-budget';
import { JudgeRateLimitError, type JudgeClient } from '../gold/judge';
import {
  answerKey,
  answerPromptHash,
  buildAnswerPrompt,
  judgeAnswers,
  parseAnswerJudgement,
  prepareAnswer,
  readAnswerLedger,
  type AnswerLedgerRecord,
} from './answer-judge';
import type { AnswerRecord } from './collect';
import {
  buildSupportReviewHtml,
  judgeAgreement,
  ratioWithClusterCi,
  sampleForValidation,
  supportCounts,
  supportSummary,
  validationReport,
} from './support-metrics';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const rec = (over: Partial<AnswerRecord> = {}): AnswerRecord => ({
  queryId: 'q1',
  phoneSlug: 'p',
  shownText: `The battery is 5000 mAh [c:${A}]. The screen is bright [c:${B}]. Overall a fine phone.`,
  finalText: null,
  firstDeltaMs: 1,
  totalMs: 1,
  deltaCount: 1,
  model: 'm',
  isAbstention: false,
  abstentionReason: null,
  citationRepairs: 0,
  unsupportedClaimCount: 0,
  entailmentScore: 1,
  passages: [
    { chunkId: A, sourceId: 's1', text: 'Battery capacity is 5000 mAh.' },
    { chunkId: B, sourceId: 's2', text: 'Peak brightness is high.' },
  ],
  error: null,
  generatedAt: '2026-12-09T00:00:00.000Z',
  ...over,
});

describe('prepareAnswer and buildAnswerPrompt', () => {
  it('maps citation tags to passage numbers and strips them from the sentence', () => {
    const p = prepareAnswer(rec());
    expect(p.sentences.map((s) => s.cites)).toEqual([[1], [2], []]);
    expect(p.sentences[0]!.text).toBe('The battery is 5000 mAh.');
    expect(p.passages).toHaveLength(2);
  });

  it('drops tags that point at no retrieved passage', () => {
    const ghost = '99999999-9999-4999-8999-999999999999';
    const p = prepareAnswer(rec({ shownText: `Claim here [c:${ghost}]. Another one [c:${A}].` }));
    expect(p.sentences.map((s) => s.cites)).toEqual([[], [1]]);
  });

  it('puts passages and numbered sentences with [S#] markers in the prompt', () => {
    const { user } = buildAnswerPrompt(prepareAnswer(rec()));
    expect(user).toContain('[S1]\nBattery capacity is 5000 mAh.');
    expect(user).toContain('1. The battery is 5000 mAh. [S1]');
    expect(user).toContain('3. Overall a fine phone.');
    expect(user).toContain('ids 1 to 3');
  });
});

describe('parseAnswerJudgement', () => {
  const good =
    '{"sentences":[{"id":1,"claim":true,"cited":2,"any":2},{"id":2,"claim":false,"cited":0,"any":0}]}';

  it('reads fenced JSON and raises any to cited', () => {
    const r = parseAnswerJudgement('```json\n' + good.replace('"any":2', '"any":1') + '\n```', 2);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sentences[0]).toEqual({ claim: true, cited: 2, any: 2 });
  });

  it('rejects missing, duplicate and out-of-range entries', () => {
    expect(parseAnswerJudgement(good, 3)).toEqual({ ok: false, reason: 'missing ids' });
    expect(parseAnswerJudgement(good.replace('"id":2', '"id":1'), 2).ok).toBe(false);
    expect(parseAnswerJudgement(good.replace('"cited":2', '"cited":3'), 2).ok).toBe(false);
    expect(parseAnswerJudgement(good.replace('"claim":true', '"claim":"yes"'), 2).ok).toBe(false);
    expect(parseAnswerJudgement('no json here', 2).ok).toBe(false);
  });
});

function fakeJudge(replies: (string | Error)[]): JudgeClient & { calls: number } {
  const j = {
    name: 'fake',
    model: 'fake-model',
    calls: 0,
    async complete() {
      const r = replies[Math.min(j.calls, replies.length - 1)]!;
      j.calls += 1;
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return j;
}

describe('judgeAnswers', () => {
  const reply =
    '{"sentences":[{"id":1,"claim":true,"cited":2,"any":2},{"id":2,"claim":true,"cited":1,"any":2},{"id":3,"claim":false,"cited":0,"any":0}]}';
  const setup = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wp12-'));
    return {
      dir,
      ledger: path.join(dir, 'ledger.jsonl'),
      budget: new CallBudget(path.join(dir, 'budget.json')),
    };
  };

  it('judges once, writes the ledger and does not repeat answers on a rerun', async () => {
    const { ledger, budget } = setup();
    const judge = fakeJudge([reply]);
    const first = await judgeAnswers({
      judge,
      budget,
      pool: 'nightly',
      ledgerFile: ledger,
      answers: [rec()],
    });
    expect(first).toMatchObject({ stoppedBecause: 'done', judged: 1, cached: 0, callsUsed: 1 });
    const second = await judgeAnswers({
      judge,
      budget,
      pool: 'nightly',
      ledgerFile: ledger,
      answers: [rec()],
    });
    expect(second).toMatchObject({ judged: 0, cached: 1, callsUsed: 0 });
    expect(judge.calls).toBe(1);
    const rows = readAnswerLedger(ledger);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sentences.map((s) => s.nCited)).toEqual([1, 1, 0]);
    expect(rows[0]!.promptHash).toBe(answerPromptHash());
    expect(budget.used('nightly')).toBe(1);
  });

  it('judges again when the answer text changes', async () => {
    const { ledger, budget } = setup();
    const judge = fakeJudge([reply]);
    await judgeAnswers({ judge, budget, pool: 'nightly', ledgerFile: ledger, answers: [rec()] });
    const changed = rec({
      shownText: `The battery is 4000 mAh [c:${A}]. The screen is bright [c:${B}]. Overall fine.`,
    });
    expect(answerKey(changed, answerPromptHash())).not.toBe(answerKey(rec(), answerPromptHash()));
    await judgeAnswers({ judge, budget, pool: 'nightly', ledgerFile: ledger, answers: [changed] });
    expect(judge.calls).toBe(2);
  });

  it('stops when the daily limit is reached and keeps earlier results', async () => {
    const { ledger, budget } = setup();
    const judge = fakeJudge([reply, new JudgeRateLimitError(null, true)]);
    const r = await judgeAnswers({
      judge,
      budget,
      pool: 'nightly',
      ledgerFile: ledger,
      answers: [
        rec(),
        rec({
          queryId: 'q2',
          shownText: `Another claim [c:${A}]. And more detail [c:${B}]. Fine.`,
        }),
      ],
    });
    expect(r.stoppedBecause).toBe('daily-limit');
    expect(r.judged).toBe(1);
    expect(readFileSync(ledger, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('counts a bad reply as failed after one retry', async () => {
    const { ledger, budget } = setup();
    const judge = fakeJudge(['not json']);
    const r = await judgeAnswers({
      judge,
      budget,
      pool: 'nightly',
      ledgerFile: ledger,
      answers: [rec()],
    });
    expect(r.failed).toBe(1);
    expect(r.callsUsed).toBe(2);
  });
});

const ledgerRec = (
  queryId: string,
  sentences: AnswerLedgerRecord['sentences'],
): AnswerLedgerRecord => ({
  key: queryId,
  judge: 'j',
  model: 'm',
  promptHash: 'h',
  queryId,
  sentences,
  at: '',
});

describe('support measures', () => {
  // Answer 1: S1 claim cited fully supported; S2 claim cited partly (any 2, a wrong citation); S3 not a claim.
  // Answer 2: S1 claim, uncited, no support anywhere; S2 claim cited fully.
  const a1 = ledgerRec('a1', [
    { claim: true, cited: 2, any: 2, nCited: 1 },
    { claim: true, cited: 1, any: 2, nCited: 1 },
    { claim: false, cited: 0, any: 0, nCited: 0 },
  ]);
  const a2 = ledgerRec('a2', [
    { claim: true, cited: 0, any: 0, nCited: 0 },
    { claim: true, cited: 2, any: 2, nCited: 1 },
  ]);

  it('counts claims, cited claims and full support', () => {
    expect(supportCounts(a1)).toMatchObject({
      claims: 2,
      citedClaims: 2,
      citedClaimsFullySupported: 1,
      claimsFullySupported: 1,
      unsupportedClaims: 0,
    });
    expect(supportCounts(a2)).toMatchObject({
      claims: 2,
      citedClaims: 1,
      citedClaimsFullySupported: 1,
      claimsFullySupported: 1,
      unsupportedClaims: 1,
    });
  });

  it('computes the three ratios over claims', () => {
    const s = supportSummary([supportCounts(a1), supportCounts(a2)]);
    // Claims: 4. Unsupported: 1 -> 1/4. Cited claims: 3, fully supported 2 -> precision 2/3. Recall 2/4.
    expect(s.unsupportedSentenceRate).toMatchObject({ num: 1, den: 4, value: 0.25 });
    expect(s.citationPrecision.value).toBeCloseTo(2 / 3, 10);
    expect(s.citationRecall).toMatchObject({ num: 2, den: 4, value: 0.5 });
    expect(s.citationRecall.ci95![0]).toBeLessThanOrEqual(0.5);
    expect(s.citationRecall.ci95![1]).toBeGreaterThanOrEqual(0.5);
  });

  it('gives no interval for an empty denominator', () => {
    expect(ratioWithClusterCi([{ num: 0, den: 0 }])).toEqual({
      num: 0,
      den: 0,
      value: null,
      ci95: null,
    });
  });
});

describe('judge agreement and validation', () => {
  it('computes the weighted kappa between two judges on shared answers', () => {
    const mk = (cited: (0 | 1 | 2)[]) =>
      ledgerRec(
        'x',
        cited.map((c) => ({ claim: true, cited: c, any: c, nCited: 1 })),
      );
    const same = judgeAgreement([mk([0, 1, 2, 2])], [mk([0, 1, 2, 2])]);
    expect(same.n).toBe(4);
    expect(same.kappa).toBeCloseTo(1, 10);
    expect(same.claimAgreement).toBe(1);
    expect(judgeAgreement([mk([0])], [ledgerRec('y', [])]).n).toBe(0);
  });

  it('accepts a judge at kappa 0.6 or higher and rejects a poor one', () => {
    const human: Record<string, number> = {};
    const good = new Map<string, number>();
    const bad = new Map<string, number>();
    for (let i = 0; i < 30; i += 1) {
      const h = i % 3;
      human[`k#${i}`] = h;
      good.set(`k#${i}`, h);
      bad.set(`k#${i}`, (h + 1) % 3);
    }
    expect(validationReport(human, good)).toMatchObject({
      n: 30,
      accepted: true,
      exactAgreement: 1,
    });
    expect(validationReport(human, bad).accepted).toBe(false);
    expect(validationReport({}, good)).toMatchObject({ n: 0, accepted: false });
  });

  it('samples only cited sentences and builds a page without any judge grade', () => {
    const items = sampleForValidation([{ key: 'k', prepared: prepareAnswer(rec()) }], 10);
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.citedPassages.length > 0)).toBe(true);
    const html = buildSupportReviewHtml(items);
    expect(html).toContain('Support review');
    expect(html).not.toContain('judge');
    expect(html.match(/<section/g)).toHaveLength(2);
  });
});
