/**
 * Tests for correcting rows that are already stored.
 *
 * Purpose: a correction must change what is wrong, clear the stale embedding, and change nothing on a second run.
 */
import { describe, expect, it } from 'vitest';

import { planVerifiedCorrection, type StoredPhoneRow } from './apply-verified';

const ROW: StoredPhoneRow = {
  slug: 'apple-iphone-16-plus',
  brand: 'Apple',
  model: 'iPhone 16 Plus',
  launchDate: new Date('2024-09-20'),
  msrpUsd: '899.00',
  specJson: {
    display: { size_in: 6.1, resolution: '2556x1179', features: [] },
    chipset: 'Apple A18',
    ram_gb: 8,
    storage_options_gb: [512],
    battery_mah: 3561,
    charging: {},
    connectivity: { nfc: true },
    colors: [],
    foldable: false,
    highlights: [],
  },
};

describe('planVerifiedCorrection', () => {
  it('corrects a sibling model value and drops the stale embedding', () => {
    const plan = planVerifiedCorrection(ROW)!;
    expect(plan.changed).toContain('spec.display');
    expect((plan.set.specJson!.display as { size_in: number }).size_in).toBe(6.7);
    expect(plan.set.specEmbedding).toBeNull();
  });

  it('changes nothing the second time', () => {
    const first = planVerifiedCorrection(ROW)!;
    const corrected: StoredPhoneRow = {
      ...ROW,
      specJson: first.set.specJson!,
      msrpUsd: first.set.msrpUsd ?? ROW.msrpUsd,
      launchDate: first.set.launchDate ?? ROW.launchDate,
    };
    expect(planVerifiedCorrection(corrected)).toBeNull();
  });

  it('ignores a phone without verified facts', () => {
    expect(planVerifiedCorrection({ ...ROW, slug: 'example-phone' })).toBeNull();
  });
});
