/**
 * Tests for nugget parsing and recall, and for pairwise preference pairs and agreement.
 *
 * Contents: model-reply parsing, recall totals, pair choice and side shuffling, agreement counting.
 *
 * Notes: offline.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { describe, expect, it } from 'vitest';

import { parseNuggets, parseRecall, summarizeRecall } from './nuggets';
import { buildPreferenceHtml, choosePairs, preferenceAgreement } from './preferences';

describe('nuggets', () => {
  it('reads facts past reasoning text and fences, and drops empty ones', () => {
    const reply = '<think>{"nuggets":["no"]}</think>```json\n{"nuggets":["5000 mAh"," ",3]}\n```';
    expect(parseNuggets(reply)).toEqual(['5000 mAh']);
    expect(parseNuggets('no json')).toBeNull();
  });

  it('requires one verdict per fact', () => {
    expect(parseRecall('{"found":[true,false]}', 2)).toEqual([true, false]);
    expect(parseRecall('{"found":[true]}', 2)).toBeNull();
    expect(parseRecall('{"found":["yes","no"]}', 2)).toBeNull();
  });

  it('counts recall over all facts', () => {
    const s = summarizeRecall([{ found: [true, false, false] }, { found: [true] }]);
    expect(s).toMatchObject({ answers: 2, found: 2, total: 4, value: 0.5 });
    expect(summarizeRecall([]).value).toBeNull();
  });
});

describe('preferences', () => {
  const rank: Record<string, number> = { best: 3, second: 2, other: 1 };
  const pairs = choosePairs(
    { id: 'p1', request: 'cheap <camera> phone' },
    ['best', 'second'],
    ['other'],
    (name) => ({ name, facts: [] }),
    (x, y) => (rank[x]! >= rank[y]! ? x : y),
  );

  it('records which side the ranker prefers wherever the shuffle put it', () => {
    expect(pairs).toHaveLength(2);
    for (const p of pairs) expect(p[p.rankerPrefers].name).toBe('best');
  });

  it('escapes the request in the page and does not reveal the ranker choice', () => {
    const html = buildPreferenceHtml(pairs);
    expect(html).toContain('cheap &lt;camera&gt; phone');
    expect(html).not.toContain('rankerPrefers');
  });

  it('measures agreement over clear choices only', () => {
    const [one, two] = pairs;
    const wrong = two!.rankerPrefers === 'a' ? 'b' : 'a';
    expect(
      preferenceAgreement(pairs, { [one!.id]: one!.rankerPrefers, [two!.id]: wrong }),
    ).toMatchObject({ clear: 2, agreed: 1, value: 0.5 });
    expect(preferenceAgreement(pairs, { [one!.id]: 'same' })).toMatchObject({
      answered: 1,
      clear: 0,
      value: null,
    });
  });
});
