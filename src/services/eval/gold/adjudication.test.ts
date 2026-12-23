/**
 * Tests for the adjudication tooling.
 *
 * Contents: consensus rule, sample size and strata, blind page content, human label import, report logic.
 *
 * Notes: invented items only. The report test uses a sample built so the kappa follows from the construction.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { describe, expect, it } from 'vitest';

import {
  adjudicationReport,
  buildBlindReviewHtml,
  consensusLabel,
  parseHumanLabels,
  selectAdjudicationSample,
  withLatestGrades,
  type JudgedItem,
  type SampledItem,
} from './adjudication';

const items = (n: number): JudgedItem[] =>
  Array.from({ length: n }, (_, i) => {
    const g = i % 4;
    const second = i % 5 === 0 ? Math.min(3, g + 1) : g;
    return {
      key: `q${i}:c${i}`,
      query: `question ${i}`,
      passage: `passage ${i} <b>`,
      llm: { groq: g, nim: second },
    };
  });

describe('consensusLabel', () => {
  it('rounds the mean down', () => {
    expect(consensusLabel({ a: 1, b: 2 })).toBe(1);
    expect(consensusLabel({ a: 3, b: 3 })).toBe(3);
    expect(() => consensusLabel({})).toThrow();
  });
});

describe('selectAdjudicationSample', () => {
  const all = items(200);
  it('selects the requested fraction with at least half at random and no repeats', () => {
    const s = selectAdjudicationSample(all, { fraction: 0.22, seed: 3 });
    expect(s).toHaveLength(Math.ceil(200 * 0.22));
    expect(new Set(s.map((x) => x.key)).size).toBe(s.length);
    expect(s.filter((x) => x.stratum === 'random').length).toBeGreaterThanOrEqual(
      Math.ceil(s.length * 0.5),
    );
  });
  it('puts only judge-disagreement items in the disagreement stratum', () => {
    const s = selectAdjudicationSample(all, { seed: 3 });
    for (const x of s.filter((y) => y.stratum === 'disagreement'))
      expect(Math.max(...Object.values(x.llm))).toBeGreaterThan(Math.min(...Object.values(x.llm)));
  });
  it('covers every consensus grade in the random stratum', () => {
    const s = selectAdjudicationSample(all, { seed: 3 });
    const grades = new Set(
      s.filter((x) => x.stratum === 'random').map((x) => consensusLabel(x.llm)),
    );
    expect(grades.size).toBe(4);
  });
  it('is repeatable for one seed and rejects bad options', () => {
    expect(selectAdjudicationSample(all, { seed: 9 })).toEqual(
      selectAdjudicationSample(all, { seed: 9 }),
    );
    expect(() => selectAdjudicationSample(all, { randomShare: 0.2 })).toThrow();
    expect(() => selectAdjudicationSample(all, { fraction: 0 })).toThrow();
  });
});

describe('blind review page and import', () => {
  const sample = selectAdjudicationSample(items(40), { fraction: 0.5, seed: 1 });
  it('shows questions and passages, escapes HTML, and never shows LLM labels or judge names', () => {
    const html = buildBlindReviewHtml(sample);
    expect(html).toContain('question');
    expect(html).toContain('&lt;b&gt;');
    expect(html).not.toContain('groq');
    expect(html).not.toContain('nim');
    expect(html).not.toContain('disagreement');
  });
  it('imports valid grades and reports unknown and missing keys', () => {
    const first = sample[0]!.key;
    const r = parseHumanLabels({ [first]: 2, 'nope:x': 1 }, sample);
    expect(r.labels).toEqual({ [first]: 2 });
    expect(r.unknownKeys).toEqual(['nope:x']);
    expect(r.missingKeys).toHaveLength(sample.length - 1);
  });
  it('rejects out-of-range grades and non-objects', () => {
    expect(() => parseHumanLabels({ [sample[0]!.key]: 4 }, sample)).toThrow();
    expect(() => parseHumanLabels([], sample)).toThrow();
  });
});

describe('adjudicationReport', () => {
  const mk = (i: number, llm: number, stratum: SampledItem['stratum']): SampledItem => ({
    key: `k${i}`,
    query: 'q',
    passage: 'p',
    llm: { groq: llm, nim: llm },
    stratum,
  });
  const sample = [
    ...[0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3].map((g, i) => mk(i, g, 'random')),
    mk(100, 0, 'disagreement'),
  ];
  it('computes kappa on the random stratum only and flags acceptance', () => {
    const human: Record<string, number> = {};
    sample.forEach((s) => {
      human[s.key] = s.llm.groq!;
    });
    human.k100 = 3; // a big miss in the disagreement stratum must not change kappa
    const r = adjudicationReport(sample, human, { seed: 2 });
    expect(r.nRandom).toBe(12);
    expect(r.kappa!.value).toBeCloseTo(1, 12);
    expect(r.accepted).toBe(true);
    expect(r.exactAgreementRandom).toBe(1);
    expect(r.bigMissShare).toBeCloseTo(1 / 13, 12);
  });
  it('does not accept low agreement and handles an empty human set', () => {
    const human: Record<string, number> = {};
    sample
      .filter((s) => s.stratum === 'random')
      .forEach((s) => {
        human[s.key] = 3 - s.llm.groq!;
      });
    expect(adjudicationReport(sample, human).accepted).toBe(false);
    const none = adjudicationReport(sample, {});
    expect(none.kappa).toBeNull();
    expect(none.accepted).toBe(false);
  });
});

describe('a sheet built before every judge finished', () => {
  const sample: SampledItem[] = [
    { key: 'a', query: 'q', passage: 'p', llm: { nim: 3 }, stratum: 'random' },
    { key: 'b', query: 'q', passage: 'p', llm: { nim: 0 }, stratum: 'random' },
    { key: 'c', query: 'q', passage: 'p', llm: { nim: 2 }, stratum: 'random' },
  ];

  it('picks up the grades that arrived after it was built', () => {
    const latest = new Map([['a', { nim: 3, groq: 1 }]]);
    const out = withLatestGrades(sample, latest);
    expect(out[0]!.llm).toEqual({ nim: 3, groq: 1 });
    expect(out[1]!.llm).toEqual({ nim: 0 });
  });

  it('scores each judge only on the items that judge graded', () => {
    const graded = withLatestGrades(
      sample,
      new Map([
        ['a', { groq: 3 }],
        ['b', { groq: 0 }],
      ]),
    );
    const r = adjudicationReport(graded, { a: 3, b: 0, c: 2 }, { seed: 1 });
    expect(r.perJudge.nim).toBeCloseTo(1);
    expect(r.perJudge.groq).toBeCloseTo(1);
  });
});
