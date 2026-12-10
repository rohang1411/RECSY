/**
 * Tests for the spec coverage census.
 *
 * Contents: yes/no/unknown counts over a three-phone catalog worked out by hand.
 *
 * Notes: Plan 35 WP-26. Pure.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { PhoneCatalogEntry } from './catalog';
import { computeSpecCoverage } from './spec-coverage';

const phone = (slug: string, spec: Record<string, unknown> | null): PhoneCatalogEntry =>
  ({
    phoneId: slug,
    slug,
    brand: 'B',
    model: slug,
    tagline: null,
    msrpUsd: null,
    imageUrl: null,
    spec: spec === null ? null : { charging: {}, connectivity: {}, highlights: [], ...spec },
    specEmbedding: null,
    aspectScores: new Map(),
  }) as unknown as PhoneCatalogEntry;

describe('computeSpecCoverage', () => {
  it('counts yes, no and unknown per feature', () => {
    const rows = computeSpecCoverage([
      phone('a', { connectivity: { nfc: true } }),
      phone('b', { connectivity: { nfc: false } }),
      phone('c', null),
    ]);
    const nfc = rows.find((r) => r.feature === 'nfc')!;
    expect(nfc).toMatchObject({ yes: 1, no: 1, unknown: 1, total: 3 });
    expect(nfc.knownShare).toBeCloseTo(2 / 3);
  });

  it('returns a null share for an empty catalog', () => {
    expect(computeSpecCoverage([])[0]!.knownShare).toBeNull();
  });
});
