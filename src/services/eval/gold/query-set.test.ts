/**
 * Tests for the gold query set rules.
 *
 * Contents: normalization, ids, deterministic split, scrubber redactions and drops, composition checks.
 *
 * Notes: all queries here are invented for the tests; none is real user data or part of the gold set.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { describe, expect, it } from 'vitest';

import {
  PLAN_35_TARGETS,
  checkComposition,
  normalizeQuery,
  queryId,
  scrubQuery,
  splitFor,
  type GoldQuery,
} from './query-set';

const make = (text: string, over: Partial<GoldQuery> = {}): GoldQuery => ({
  id: queryId(text),
  text,
  task: 'qa',
  origin: 'authored',
  category: 'spec-lookup',
  segment: 'mid',
  phones: [],
  answerability: 'answerable',
  language: 'en',
  split: splitFor(text),
  ...over,
});

describe('normalizeQuery, queryId and splitFor', () => {
  it('treats case, spacing and edge punctuation as the same query', () => {
    expect(normalizeQuery('  Does the  Pixel 9 have wireless charging?? ')).toBe(
      'does the pixel 9 have wireless charging',
    );
    expect(queryId('Battery life of X?')).toBe(queryId('battery   life of x'));
  });
  it('gives the same split to the same normal form', () => {
    expect(splitFor('Battery life of X?')).toBe(splitFor('battery life of x'));
  });
  it('sends roughly the dev fraction to dev (distribution check on invented text)', () => {
    const dev = Array.from({ length: 2000 }, (_, i) => splitFor(`question number ${i}`)).filter(
      (s) => s === 'dev',
    ).length;
    expect(dev / 2000).toBeGreaterThan(0.35);
    expect(dev / 2000).toBeLessThan(0.45);
  });
});

describe('scrubQuery', () => {
  it('redacts emails, urls, handles, phone numbers and order ids', () => {
    const r = scrubQuery(
      'mail me at jane.doe@example.com or call +1 (415) 555-0134, order AB-1234567 see https://x.test/a @janedoe battery?',
    );
    expect(r.text).not.toMatch(/example\.com|555|1234567|x\.test|janedoe/);
    expect(r.redactions).toBe(5);
  });
  it('keeps ordinary spec numbers', () => {
    const r = scrubQuery('is 5000 mAh with 120W charging under 600 dollars');
    expect(r.redactions).toBe(0);
    expect(r.keep).toBe(true);
  });
  it('drops queries under three words, including ones that are mostly redactions', () => {
    expect(scrubQuery('best phone').keep).toBe(false);
    expect(scrubQuery('call 415 555 0134 now').keep).toBe(false);
  });
});

describe('checkComposition', () => {
  const small = {
    counts: { qa: 3, extraction: 0, recommendation: 0 },
    maxLogShare: 0.4,
    minUnanswerableShare: 0.3,
  };
  const base = [
    make('does the pixel nine have wireless charging'),
    make('which phone under 500 dollars has the best battery'),
    make('how fast does the galaxy s30 charge', { answerability: 'unanswerable' }),
  ];
  it('passes a valid set', () => {
    expect(checkComposition(base, small)).toEqual([]);
  });
  it('flags duplicates, wrong splits and bad ids', () => {
    const bad = [
      ...base,
      make('Does the Pixel Nine have wireless charging?'),
      { ...base[0]!, id: 'aaaaaaaaaaaa' },
    ];
    const text = checkComposition(bad, small).join('\n');
    expect(text).toContain('duplicate of');
    expect(text).toContain('id does not match');
  });
  it('flags a log-heavy set and missing hard questions', () => {
    const logs = base.map((q) => ({
      ...q,
      origin: 'log' as const,
      answerability: 'answerable' as const,
    }));
    const text = checkComposition(logs, small).join('\n');
    expect(text).toContain('log share');
    expect(text).toContain('unanswerable or adversarial share');
  });
  it('flags a logged query that still holds personal data', () => {
    const q = make('email me at jane.doe@example.com about the battery', { origin: 'log' });
    expect(
      checkComposition([q], {
        ...small,
        counts: { qa: 1, extraction: 0, recommendation: 0 },
      }).join(),
    ).toContain('personal data');
  });
  it('flags counts below the Plan 35 targets', () => {
    expect(checkComposition(base, PLAN_35_TARGETS).join('\n')).toContain('qa: 3 of 300');
  });
});
