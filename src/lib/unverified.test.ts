/**
 * Tests for the unverified-sentence marker helpers (Plan 35 WP-23).
 *
 * Contents: matching of server-reported sentences against raw streamed text.
 *
 * Notes: uses fixed strings only.
 *
 * Used by: `pnpm test`.
 */
import { describe, expect, it } from 'vitest';

import { markUnverified, stripCitationTags } from './unverified';

const ID = '11111111-1111-4111-8111-111111111111';

describe('markUnverified', () => {
  it('returns one unflagged segment when nothing is flagged', () => {
    expect(markUnverified('Hello there.', [])).toEqual([
      { text: 'Hello there.', unverified: false },
    ]);
  });

  it('flags the sentence whose cleaned text matches and keeps the others', () => {
    const text = `Battery is 5000 mAh [c:${ID}]. It charges at 120 W [c:${ID}]. The screen is bright.`;
    const segs = markUnverified(text, [stripCitationTags(`It charges at 120 W [c:${ID}].`)]);
    expect(segs.map((s) => s.unverified)).toEqual([false, true, false]);
    expect(segs.map((s) => s.text).join('')).toBe(text);
    expect(segs[1]!.text).toContain('120 W');
  });

  it('merges adjacent sentences that share a state and loses no text', () => {
    const text = `A one [c:${ID}]. B two [c:${ID}]. C three.`;
    const segs = markUnverified(text, [
      stripCitationTags(`A one [c:${ID}].`),
      stripCitationTags(`B two [c:${ID}].`),
    ]);
    expect(segs).toHaveLength(2);
    expect(segs[0]!.unverified).toBe(true);
    expect(segs.map((s) => s.text).join('')).toBe(text);
  });

  it('ignores a flagged sentence that is not in the text', () => {
    const segs = markUnverified('Only this.', ['Something else.']);
    expect(segs).toEqual([{ text: 'Only this.', unverified: false }]);
  });
});
