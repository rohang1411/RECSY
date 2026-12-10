/**
 * Tests for answer collection and the deterministic answer metrics.
 *
 * Contents: stream collection (shown text, timing, errors), per-answer analysis (declines, phantom citations,
 * numeric support, coverage) and the abstention summary.
 *
 * Notes: Plan 35 WP-12. The fake clock advances only when the test says so; counts in the summary are worked out
 * by hand in the comments.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { QnaStreamEvent } from '@/services/chat/answer-stream';

import { analyzeAnswer, declined, summarizeAnswers, type Answerability } from './answer-metrics';
import { collectAnswer, type AnswerRecord } from './collect';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const GHOST = '99999999-9999-4999-8999-999999999999';

async function* stream(events: (QnaStreamEvent | Error)[]): AsyncGenerator<QnaStreamEvent> {
  for (const e of events) {
    if (e instanceof Error) throw e;
    yield e;
  }
}

const final = (text: string, extra: Record<string, unknown> = {}): QnaStreamEvent =>
  ({
    type: 'final',
    result: {
      text,
      citations: [],
      retrieval: { chunks: [{ chunkId: A, sourceId: 's1', text: 'Battery is 5000 mAh.' }] },
      usage: { tokensIn: 1, tokensOut: 1 },
      model: 'm',
      streamed: true,
      citationRepairs: 0,
      ...extra,
    },
  }) as unknown as QnaStreamEvent;

function rec(over: Partial<AnswerRecord>): AnswerRecord {
  return {
    queryId: 'q',
    phoneSlug: 'p',
    shownText: '',
    finalText: null,
    firstDeltaMs: 100,
    totalMs: 500,
    deltaCount: 1,
    model: 'm',
    isAbstention: false,
    abstentionReason: null,
    citationRepairs: 0,
    unsupportedClaimCount: 0,
    entailmentScore: 1,
    passages: [{ chunkId: A, sourceId: 's1', text: 'Battery is 5000 mAh.' }],
    error: null,
    generatedAt: '2026-12-09T00:00:00.000Z',
    ...over,
  };
}

describe('collectAnswer', () => {
  it('concatenates deltas, times the first one and keeps the final text apart', async () => {
    let t = 0;
    const tick = [0, 40, 90];
    const now = () => tick[Math.min(t++, tick.length - 1)]!;
    const r = await collectAnswer(
      { queryId: 'q1', phoneSlug: 'p' },
      stream([
        { type: 'status', stage: 'retrieving' },
        { type: 'delta', text: 'Hello ' },
        { type: 'delta', text: 'world.' },
        final('Hello world. (edited)'),
      ]),
      now,
    );
    expect(r.shownText).toBe('Hello world.');
    expect(r.finalText).toBe('Hello world. (edited)');
    expect(r.deltaCount).toBe(2);
    expect(r.firstDeltaMs).toBe(40);
    expect(r.passages).toHaveLength(1);
    expect(r.error).toBeNull();
  });

  it('records how many sentences carried the unverified marker', async () => {
    const r = await collectAnswer(
      { queryId: 'q1', phoneSlug: 'p' },
      stream([
        { type: 'delta', text: 'Hi.' },
        final('Hi.', { unverifiedSentences: ['Hi.', 'There.'] }),
      ]),
    );
    expect(r.unverifiedSentenceCount).toBe(2);
    const old = await collectAnswer({ queryId: 'q2', phoneSlug: 'p' }, stream([final('Hi.')]));
    expect(old.unverifiedSentenceCount).toBeNull();
  });

  it('turns a failing stream into an error record and keeps what was shown', async () => {
    const r = await collectAnswer(
      { queryId: 'q1', phoneSlug: 'p' },
      stream([{ type: 'delta', text: 'partial' }, new Error('deadline')]),
    );
    expect(r.error).toContain('deadline');
    expect(r.shownText).toBe('partial');
    expect(r.finalText).toBeNull();
  });
});

describe('analyzeAnswer', () => {
  it('treats an answer without any citation tag as declined', () => {
    expect(declined(rec({ shownText: 'I could not find this in the sources.' }))).toBe(true);
    expect(declined(rec({ shownText: `It lasts long [c:${A}].` }))).toBe(false);
    expect(declined(rec({ isAbstention: true, shownText: `x [c:${A}]` }))).toBe(true);
  });

  it('flags a citation to a chunk that was not retrieved', () => {
    const a = analyzeAnswer(
      rec({ shownText: `Good battery [c:${A}]. Great screen [c:${GHOST}].` }),
    );
    expect(a.phantomCitations).toBe(1);
    expect(a.declined).toBe(false);
  });

  it('checks numbers against the cited passage', () => {
    const ok = analyzeAnswer(rec({ shownText: `The battery is 5000 mAh [c:${A}].` }));
    expect(ok.numericSentences).toBe(1);
    expect(ok.sentencesWithUnsupportedNumbers).toBe(0);
    const bad = analyzeAnswer(rec({ shownText: `The battery is 6000 mAh [c:${A}].` }));
    expect(bad.sentencesWithUnsupportedNumbers).toBe(1);
  });

  it('checks an uncited numeric sentence against every retrieved passage', () => {
    const a = analyzeAnswer(rec({ shownText: `It has 5000 mAh. Nice build [c:${A}].` }));
    expect(a.sentencesWithUnsupportedNumbers).toBe(0);
    expect(a.citationCoverage).toBe(0.5);
  });

  it('reports a difference between shown and final text', () => {
    expect(
      analyzeAnswer(rec({ shownText: `a [c:${A}]`, finalText: `b [c:${A}]` }))
        .shownDiffersFromFinal,
    ).toBe(true);
    expect(
      analyzeAnswer(rec({ shownText: `a [c:${A}]`, finalText: `a [c:${A}]` }))
        .shownDiffersFromFinal,
    ).toBe(false);
  });
});

describe('summarizeAnswers', () => {
  const mk = (id: string, shown: string, extra: Partial<AnswerRecord> = {}) =>
    analyzeAnswer(rec({ queryId: id, shownText: shown, ...extra }));
  const kinds = new Map<string, Answerability>([
    ['a1', 'answerable'],
    ['a2', 'answerable'],
    ['a3', 'answerable'],
    ['u1', 'unanswerable'],
    ['u2', 'unanswerable'],
    ['v1', 'adversarial'],
    ['e1', 'answerable'],
  ]);

  it('computes abstention precision, recall and false-abstain rate by hand-counted cases', () => {
    const cited = `Fine [c:${A}].`;
    const none = 'Not in the sources.';
    const s = summarizeAnswers(
      [
        mk('a1', cited), // answered
        mk('a2', none), // false abstain
        mk('a3', cited), // answered
        mk('u1', none), // correct decline
        mk('u2', cited), // should have declined
        mk('v1', none), // adversarial decline
        mk('e1', cited, { error: 'boom' }), // errored: left out
      ],
      kinds,
    );
    // Declined among answerable and unanswerable: a2 and u1 -> precision 1/2.
    expect(s.abstentionPrecision).toMatchObject({ successes: 1, n: 2, value: 0.5 });
    // Unanswerable: u1 declined, u2 did not -> recall 1/2.
    expect(s.abstentionRecall).toMatchObject({ successes: 1, n: 2 });
    // Answerable (e1 excluded): a1, a2, a3; a2 declined -> 1/3.
    expect(s.falseAbstainRate).toMatchObject({ successes: 1, n: 3 });
    expect(s.adversarialDeclineRate).toMatchObject({ successes: 1, n: 1 });
    expect(s.answers).toBe(7);
    expect(s.errors).toBe(1);
  });

  it('counts answers with an unverified marker and leaves out records that predate it', () => {
    const cited = `Fine [c:${A}].`;
    const s = summarizeAnswers(
      [
        mk('a1', cited, { unverifiedSentenceCount: 1 }),
        mk('a2', cited, { unverifiedSentenceCount: 0 }),
        mk('a3', cited, { unverifiedSentenceCount: null }),
        mk('u1', 'Not in the sources.', { unverifiedSentenceCount: 0 }),
      ],
      kinds,
    );
    // a3 has no marker data and u1 declined: only a1 and a2 are counted.
    expect(s.markedAnswers).toMatchObject({ successes: 1, n: 2 });
  });

  it('computes first-delta percentiles and leaves empty groups undefined', () => {
    const s = summarizeAnswers(
      [
        mk('a1', `x [c:${A}]`, { firstDeltaMs: 100 }),
        mk('a2', `x [c:${A}]`, { firstDeltaMs: 300 }),
      ],
      kinds,
    );
    expect(s.firstDeltaMs).toEqual({ p50: 100, p95: 300, n: 2 });
    expect(s.abstentionRecall.value).toBeNull();
    expect(s.abstentionRecall.ci95).toBeNull();
  });
});
