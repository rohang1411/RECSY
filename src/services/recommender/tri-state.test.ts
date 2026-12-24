/**
 * Tests for unknown versus absent hardware features (Plan 35 WP-26).
 *
 * Contents: tri-state feature status, typed deal-breakers, ranking of unconfirmed must-haves and missing form
 * factor values.
 *
 * Notes: pure; fixtures are built here and worked out by hand. The wrongly-excluded rate on real catalog and
 * queries is measured with `pnpm eval:recommender rank`, not here.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { AspectName } from '@/lib/constants';

import type { PhoneCatalogEntry } from './catalog';
import {
  assessHardFeatures,
  featureStatus,
  parseDealBreaker,
  passesVerifiedHardFeatures,
} from './hard-features';
import { passesHardFilters, rankCandidates } from './match';
import type { UserRequirements } from './requirements-schema';

type Spec = NonNullable<PhoneCatalogEntry['spec']>;

function phone(slug: string, spec: Partial<Spec> | null): PhoneCatalogEntry {
  const base: Spec = {
    display: { size_in: 6.4, resolution: '1080x2400', features: [] },
    chipset: 'Test Chip',
    ram_gb: 8,
    storage_options_gb: [128],
    battery_mah: 4500,
    charging: {},
    connectivity: {},
    colors: [],
    foldable: false,
    highlights: [],
  } as unknown as Spec;
  return {
    phoneId: `id-${slug}`,
    slug,
    brand: 'TestCo',
    model: slug,
    tagline: null,
    msrpUsd: '500.00',
    imageUrl: null,
    spec: spec === null ? null : ({ ...base, ...spec } as Spec),
    specEmbedding: null,
    aspectScores: new Map<AspectName, number>([['camera', 7]]),
    launchDate: null,
  };
}

const req = (p: Partial<UserRequirements>): UserRequirements =>
  ({
    budget_usd: null,
    priorities: [],
    must_haves: [],
    deal_breakers: [],
    use_cases: [],
    brand_preference: { liked: [], disliked: [] },
    confidence: 0.9,
    ...p,
  }) as UserRequirements;

describe('featureStatus', () => {
  it('is unknown when the spec does not record the value', () => {
    const p = phone('a', {});
    for (const f of [
      'nfc',
      'wireless_charging',
      'headphone_jack',
      'microsd_slot',
      'water_resistance',
      'telephoto_camera',
      'high_refresh_rate',
    ] as const)
      expect(featureStatus(p, f)).toBe('unknown');
    expect(featureStatus(phone('n', null), 'nfc')).toBe('unknown');
  });

  it('is yes or no when the spec records it', () => {
    expect(featureStatus(phone('a', { connectivity: { nfc: true } }), 'nfc')).toBe('yes');
    expect(featureStatus(phone('a', { connectivity: { nfc: false } }), 'nfc')).toBe('no');
    expect(featureStatus(phone('a', { charging: { wireless_w: 15 } }), 'wireless_charging')).toBe(
      'yes',
    );
    expect(featureStatus(phone('a', { charging: { wireless_w: 0 } }), 'wireless_charging')).toBe(
      'no',
    );
    expect(featureStatus(phone('a', { ip_rating: 'IP54' }), 'water_resistance')).toBe('no');
    expect(featureStatus(phone('a', { ip_rating: 'IP68' }), 'water_resistance')).toBe('yes');
    expect(
      featureStatus(
        phone('a', {
          display: { size_in: 6.7, resolution: 'x', refresh_rate_hz: 60, features: [] },
        }),
        'high_refresh_rate',
      ),
    ).toBe('no');
  });
});

describe('must-haves', () => {
  it('keeps an unknown phone, excludes a confirmed miss, and lists what it could not confirm', () => {
    const r = req({ must_haves: ['wireless charging'] });
    const unknown = phone('u', {});
    const miss = phone('m', { charging: { wireless_w: 0 } });
    const hit = phone('h', { charging: { wireless_w: 15 } });
    expect(passesVerifiedHardFeatures(unknown, r)).toBe(true);
    expect(passesVerifiedHardFeatures(miss, r)).toBe(false);
    expect(assessHardFeatures(unknown, r).unconfirmed).toEqual(['wireless charging']);
    expect(assessHardFeatures(hit, r).confirmed).toEqual(['wireless charging']);
  });

  it('ranks a confirmed match above an unconfirmed one with identical scores', () => {
    const r = req({ must_haves: ['wireless charging'] });
    const weights = new Map<AspectName, number>([['camera', 1]]);
    const out = rankCandidates(
      [phone('unknown', {}), phone('confirmed', { charging: { wireless_w: 15 } })],
      r,
      weights,
    );
    expect(out.picks.map((c) => c.slug)).toEqual(['confirmed', 'unknown']);
    expect(out.picks[0]!.unconfirmedMustHaves).toEqual([]);
    expect(out.picks[1]!.unconfirmedMustHaves).toEqual(['wireless charging']);
  });
});

describe('deal-breakers', () => {
  it('reads absence phrases and bare feature names', () => {
    expect(parseDealBreaker('no headphone jack')).toEqual({
      feature: 'headphone_jack',
      absenceIsDealBreaker: true,
    });
    expect(parseDealBreaker('wireless charging')).toEqual({
      feature: 'wireless_charging',
      absenceIsDealBreaker: false,
    });
    expect(parseDealBreaker('curved screen').feature).toBe('unknown');
  });

  it('excludes by the matrix only when the spec settles it', () => {
    const r = req({ deal_breakers: ['no headphone jack'] });
    expect(
      passesVerifiedHardFeatures(phone('without', { connectivity: { jack_3_5mm: false } }), r),
    ).toBe(false);
    expect(
      passesVerifiedHardFeatures(phone('with', { connectivity: { jack_3_5mm: true } }), r),
    ).toBe(true);
    const unknown = phone('unknown', {});
    expect(passesVerifiedHardFeatures(unknown, r)).toBe(true);
    expect(assessHardFeatures(unknown, r).unverifiedDealBreakers).toEqual(['no headphone jack']);
  });

  it('leaves platform and unrecognized deal-breakers to the text check', () => {
    const a = assessHardFeatures(
      phone('x', {}),
      req({ deal_breakers: ['iPhone', 'curved screen'] }),
    );
    expect(a.textDealBreakers).toEqual(['iPhone', 'curved screen']);
    expect(a.passes).toBe(true);
  });

  it('removes a phone whose unrecognized deal-breaker appears in its text', () => {
    const curved = { ...phone('curved', {}), tagline: 'Curved screen flagship' };
    const out = rankCandidates(
      [curved, phone('flat', {})],
      req({ deal_breakers: ['curved screen'] }),
      new Map<AspectName, number>([['camera', 1]]),
    );
    expect(out.picks.map((c) => c.slug)).toEqual(['flat']);
  });
});

describe('form factor limits with missing values', () => {
  const opts = { relaxBudgetMax: false, ignoreFoldable: false };
  it('keeps a phone with no recorded weight, excludes one over the limit, and reports the gap', () => {
    const r = req({ form_factor: { weight_max_g: 200 } } as Partial<UserRequirements>);
    expect(passesHardFilters(phone('unknown', {}), r, opts)).toBe(true);
    expect(passesHardFilters(phone('heavy', { weight_g: 230 }), r, opts)).toBe(false);
    expect(passesHardFilters(phone('light', { weight_g: 180 }), r, opts)).toBe(true);
    const out = rankCandidates(
      [phone('unknown', {})],
      r,
      new Map<AspectName, number>([['camera', 1]]),
    );
    expect(out.picks[0]!.unconfirmedMustHaves).toEqual(['weight under 200 g']);
  });
});

describe('evidence for a feature', () => {
  it('does not read a denial in a highlight as the feature', () => {
    const p = phone('d', {
      highlights: ['No headphone jack', 'ships without a microSD card slot'],
    });
    expect(featureStatus(p, 'headphone_jack')).toBe('unknown');
    expect(featureStatus(p, 'microsd_slot')).toBe('unknown');
  });

  it('trusts an explicit spec value over highlight text', () => {
    const p = phone('e', {
      highlights: ['headphone jack adapter in the box', 'wireless charging stand compatible'],
      connectivity: { jack_3_5mm: false, network_5g: false },
      charging: { wireless_w: 0 },
      chipset: 'Dimensity 7025',
    });
    expect(featureStatus(p, 'headphone_jack')).toBe('no');
    expect(featureStatus(p, 'wireless_charging')).toBe('no');
    expect(featureStatus(p, 'network_5g')).toBe('no');
  });

  it('says there is no telephoto only when the camera list is complete', () => {
    const rear_cameras = [{ type: 'main' as const, mp: 50 }];
    expect(featureStatus(phone('f', { rear_cameras }), 'telephoto_camera')).toBe('unknown');
    const complete = phone('g', { rear_cameras, rear_cameras_complete: true });
    expect(featureStatus(complete, 'telephoto_camera')).toBe('no');
  });

  it('does not infer 5G from the launch year or a 4G chipset', () => {
    const p = { ...phone('h', { chipset: 'Snapdragon 685' }), launchDate: new Date('2025-03-01') };
    expect(featureStatus(p, 'network_5g')).toBe('unknown');
    expect(featureStatus(phone('i', { chipset: 'Snapdragon 8 Elite' }), 'network_5g')).toBe('yes');
  });
});
