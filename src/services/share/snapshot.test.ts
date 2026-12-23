/**
 * Unit tests for the public share snapshot.
 *
 * Contents: the allowlist and its limits.
 * Notes: no database.
 * Used by: `pnpm test`.
 */
import { describe, expect, it } from 'vitest';

import { buildShareSnapshot } from './snapshot';

const stored = {
  phoneId: 'secret-id',
  slug: 'acme-one',
  brand: 'Acme',
  model: 'One',
  score: 0.8,
  summary: 'Strongest on camera.',
  imageUrl: null,
  unconfirmedMustHaves: ['works on my boat'],
  trace: {
    aspectBreakdown: [
      {
        aspect: 'camera',
        supportingQuotes: [
          { excerpt: 'x'.repeat(400), sourceTitle: 'A review' },
          { excerpt: 'second quote' },
        ],
      },
    ],
    matchedMustHaves: ['typed by the user'],
  },
};

describe('buildShareSnapshot', () => {
  it('copies only the allowlisted fields and nothing the user typed', () => {
    const snapshot = buildShareSnapshot([stored])!;
    const text = JSON.stringify(snapshot);
    expect(text).not.toContain('boat');
    expect(text).not.toContain('typed by the user');
    expect(text).not.toContain('secret-id');
    expect(snapshot.picks[0]).toMatchObject({ slug: 'acme-one', hasUnconfirmed: true });
    expect(snapshot.picks[0]!.evidence).toHaveLength(1);
    expect(snapshot.picks[0]!.evidence[0]!.excerpt.length).toBe(300);
  });

  it('publishes nothing when no pick can be read', () => {
    expect(buildShareSnapshot([])).toBeNull();
    expect(buildShareSnapshot([{ nope: true }, null])).toBeNull();
  });
});
