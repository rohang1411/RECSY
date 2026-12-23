/**
 * Tests for spec conflict detection in review text.
 *
 * Contents: claim extraction, tolerances, and the skip rules for comparisons and other variants.
 *
 * Notes: Plan 35 WP-27. Fixture phone and sentences; no database.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { PhoneSpec } from '@/features/phones/schema';

import { extractClaims, findSpecConflicts } from './source-conflicts';

const spec = {
  display: {
    size_in: 6.3,
    resolution: '1280x2856',
    refresh_rate_hz: 120,
    peak_brightness_nits: 2000,
    features: [],
  },
  chipset: 'X',
  ram_gb: 12,
  storage_options_gb: [128],
  battery_mah: 4700,
  charging: { wired_w: 27, wireless_w: 21 },
  weight_g: 199,
  connectivity: {},
  colors: [],
  foldable: false,
  highlights: [],
} as unknown as PhoneSpec;

describe('extractClaims', () => {
  it('reads a peak brightness written with a thousands separator as the whole number', () => {
    const values = extractClaims(
      'Peak brightness is 2,000 nits. We measured a maximum of 1,550 nits. It peaks at 800 nits.',
    ).map((claim) => claim.value);

    expect(values).toEqual([2000, 1550, 800]);
  });

  it('reads each kind of claim with its sentence', () => {
    const claims = extractClaims(
      'The battery is 4,700 mAh. It charges at 27W wired and 21W wireless. The 6.3-inch display runs at 120Hz. It weighs 199 g with 12GB RAM and hits 2000 nits peak.',
    );
    const keys = claims.map((c) => `${c.key}:${c.value}`).sort();
    expect(keys).toEqual(
      [
        'battery_mah:4700',
        'wired_w:27',
        'wireless_w:21',
        'refresh_hz:120',
        'screen_in:6.3',
        'weight_g:199',
        'ram_gb:12',
        'peak_nits:2000',
      ].sort(),
    );
  });
});

describe('findSpecConflicts', () => {
  const find = (text: string, model = 'Pixel 9 Pro') => findSpecConflicts(text, model, spec);

  it('accepts claims within tolerance', () => {
    expect(find('The battery is 4,800 mAh. It weighs 201 g.')).toEqual([]);
  });

  it('flags a battery and a wired charging claim beyond tolerance', () => {
    const c = find('The battery is 5,500 mAh. It charges at 45W wired.');
    expect(c.map((x) => x.key)).toEqual(['battery_mah', 'wired_w']);
    expect(c[0]).toMatchObject({ value: 5500, specValue: 4700 });
  });

  it('tells wireless from wired by context', () => {
    expect(find('It supports 15W wireless charging.').map((x) => x.key)).toEqual(['wireless_w']);
  });

  it('does not flag a slower refresh mode, but flags a faster one', () => {
    expect(find('The screen can drop to a 60Hz refresh rate.')).toEqual([]);
    expect(find('The display refreshes at 165Hz.').map((x) => x.key)).toEqual(['refresh_hz']);
  });

  it('skips comparisons and other variants', () => {
    expect(find('Compared to the previous model the battery is 5,500 mAh.')).toEqual([]);
    expect(find('The Pixel 9 Pro XL has a 5,060 mAh battery.')).toEqual([]);
    expect(find('The Ultra version packs a 5,500 mAh battery.')).toEqual([]);
  });

  it('keeps a sentence about the same variant the phone is', () => {
    expect(find('The Pro has a 5,500 mAh battery.', 'Pixel 9 Pro').map((x) => x.key)).toEqual([
      'battery_mah',
    ]);
  });

  it('compares RAM exactly and ignores a catalog wattage of 0', () => {
    expect(find('It ships with 16GB RAM.').map((x) => x.key)).toEqual(['ram_gb']);
    const zero = { ...spec, charging: { wired_w: 27, wireless_w: 0 } } as unknown as PhoneSpec;
    expect(findSpecConflicts('It supports 15W wireless charging.', 'Pixel 9', zero)).toEqual([]);
  });
});
