/**
 * Tests for the sourced spec facts and the places that apply them.
 *
 * Purpose: a sibling model's values, guessed values and junk rows reached production because nothing checked what a
 * catalog write was about to store. These pin the corrections and stop a refresh from undoing them.
 */
import { describe, expect, it } from 'vitest';

import { PhoneSpecSchema } from '@/features/phones/schema';

import { isLikelyCatalogPhoneTitle } from './candidate-policy';
import { CANONICAL_FLAGSHIPS, flagshipRow } from './flagship-registry';
import { canonicalBrandModel } from './identity';
import { planForWrite, type PromotionPlan } from './promote';
import {
  applyVerifiedSpec,
  ARCHIVED_SLUGS,
  isArchivedSlug,
  VERIFIED_SLUGS,
  verifiedEntry,
} from './verified-specs';

const BASE = PhoneSpecSchema.parse({
  display: { size_in: 6.8, resolution: '3088x1440', peak_brightness_nits: 1750 },
  chipset: 'wrong chip',
  ram_gb: 12,
  storage_options_gb: [1000],
  battery_mah: 5000,
  charging: { wired_w: 45 },
  connectivity: { wifi: 'Wi-Fi 6E' },
  rear_cameras: [{ type: 'periscope', mp: 200 }],
});

describe('verified spec facts', () => {
  it('lists no slug as both a real phone and an archived entry', () => {
    for (const slug of Object.keys(ARCHIVED_SLUGS)) expect(VERIFIED_SLUGS).not.toContain(slug);
  });

  it('cover every phone the flagship registry can insert', () => {
    for (const { slug } of CANONICAL_FLAGSHIPS) expect(verifiedEntry(slug), slug).not.toBeNull();
  });

  it('replace the values a sibling model left behind and keep what they say nothing about', () => {
    const spec = PhoneSpecSchema.parse(applyVerifiedSpec('samsung-galaxy-s23-fe', BASE));
    expect(spec.display.size_in).toBe(6.4);
    expect(spec.display.resolution).toBe('2340x1080');
    expect(spec.display.peak_brightness_nits).toBeUndefined();
    expect(spec.battery_mah).toBe(4500);
    expect(spec.storage_options_gb).toEqual([128, 256]);
    expect(spec.rear_cameras?.map((c) => c.type)).not.toContain('periscope');
    expect(spec.connectivity.jack_3_5mm).toBe(false);
    expect(spec.connectivity.wifi).toBe('Wi-Fi 6E');
  });

  it('leave a phone without facts unchanged', () => {
    expect(applyVerifiedSpec('example-phone', BASE)).toEqual(BASE);
  });

  it('name the junk rows that must never be promoted', () => {
    expect(isArchivedSlug('shop-switch-to-fair-switch-to-the-fairphone-gen-6')).toBe(true);
    expect(isArchivedSlug('apple-iphone-duo')).toBe(false);
  });

  it('win over the hand-written registry entry', () => {
    const entry = CANONICAL_FLAGSHIPS.find((f) => f.slug === 'google-pixel-11')!;
    const row = flagshipRow(entry);
    expect(row.msrpUsd).toBe('899.00');
    expect(row.launchDate.toISOString().slice(0, 10)).toBe('2026-08-20');
  });
});

describe('planForWrite', () => {
  const plan: PromotionPlan = {
    ok: true,
    slug: 'sony-group-sony-xperia-5-v',
    canonicalKey: 'sony group:sony xperia 5 v:2023',
    specCompleteness: 0.5,
    identities: [],
    issues: [],
    spec: BASE,
    claims: {
      brand: 'Sony Group',
      model: 'Sony Xperia 5 V',
      spec: {},
    } as unknown as PromotionPlan['claims'],
  };

  it('applies the facts of the stored phone, including its name and date', () => {
    const write = planForWrite(plan, {
      slug: 'sony-group-sony-xperia-5-v',
      specJson: { ...BASE, ip_rating: 'IP68' },
    });
    expect(write.claims?.brand).toBe('Sony');
    expect(write.claims?.model).toBe('Xperia 5 V');
    expect(write.claims?.launchDate).toBe('2023-10-13');
    expect(write.canonicalKey).not.toBe(plan.canonicalKey);
    expect(write.spec?.ip_rating).toBe('IP68');
    expect(write.spec?.connectivity.jack_3_5mm).toBe(true);
  });
});

describe('brand and headline cleanup', () => {
  it('names a phone by the brand buyers use, without repeating it in the model', () => {
    expect(canonicalBrandModel('Sony Group', 'Sony Xperia 5 V')).toEqual({
      brand: 'Sony',
      model: 'Xperia 5 V',
    });
    expect(canonicalBrandModel('OnePlus', '13')).toEqual({ brand: 'OnePlus', model: '13' });
  });

  it('rejects a page headline as a phone name', () => {
    expect(isLikelyCatalogPhoneTitle('Fairphone Switch to Fair: the Gen. 6')).toBe(false);
    expect(isLikelyCatalogPhoneTitle('Nothing Phone (3a) Pro')).toBe(true);
  });
});
