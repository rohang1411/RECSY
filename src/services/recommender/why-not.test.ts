/**
 * Unit tests for the "why not this phone?" explanation (Plan 35 WP-43).
 *
 * Contents: exclusion reasons, aspect gaps, the diversity cap and name lookup.
 * Notes: pure functions over hand-built catalog entries; no database.
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { AspectName } from '@/lib/constants';
import { DEFAULT_EXCHANGE_RATES } from '@/services/catalog/currency';

import type { PhoneCatalogEntry } from './catalog';
import type { UserRequirements } from './requirements-schema';
import { explainWhyNot, findPhoneByName, formatWhyNot } from './why-not';

const ASPECTS: AspectName[] = [
  'camera',
  'battery',
  'performance',
  'display',
  'build',
  'software',
  'value',
];
const weights = new Map(ASPECTS.map((a) => [a, 1 / ASPECTS.length] as const));

let id = 0;
function phone(
  brand: string,
  model: string,
  price: string,
  scores: Partial<Record<AspectName, number>> = {},
): PhoneCatalogEntry {
  id += 1;
  return {
    phoneId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    slug: `${brand}-${model}`.toLowerCase().replace(/ /g, '-'),
    brand,
    model,
    tagline: '',
    msrpUsd: price,
    imageUrl: null,
    spec: null,
    specEmbedding: null,
    aspectScores: new Map(ASPECTS.map((a) => [a, scores[a] ?? 7] as const)),
    launchDate: null,
  };
}

function req(partial: Partial<UserRequirements> = {}): UserRequirements {
  return {
    budget_usd: { max: 800 },
    priorities: [{ aspect: 'camera', weight: 1 }],
    must_haves: [],
    deal_breakers: [],
    use_cases: [],
    form_factor: undefined,
    brand_preference: { liked: [], disliked: [] },
    confidence: 0.9,
    ...partial,
  } as UserRequirements;
}

const picks = [
  phone('Acme', 'One', '700', { camera: 9 }),
  phone('Birch', 'Two', '650', { camera: 8 }),
];

function explain(candidate: PhoneCatalogEntry, requirements = req()) {
  return explainWhyNot({
    phone: candidate,
    picks,
    requirements,
    defaultWeights: weights,
    exchangeRates: DEFAULT_EXCHANGE_RATES,
  });
}

describe('explainWhyNot', () => {
  it('says so when the phone is already a pick', () => {
    expect(explain(picks[0]!)).toEqual({ kind: 'picked' });
  });

  it('names the budget when only the budget excludes it', () => {
    expect(explain(phone('Cedar', 'Max', '1500'))).toEqual({
      kind: 'excluded',
      reasons: ['your budget'],
    });
  });

  it('names an excluded brand', () => {
    const r = req({ brand_preference: { liked: [], disliked: ['Cedar'] } });
    expect(explain(phone('Cedar', 'Mini', '500'), r)).toEqual({
      kind: 'excluded',
      reasons: ['the brands you excluded'],
    });
  });

  it('does not blame one requirement when several are needed to exclude it', () => {
    const r = req({ brand_preference: { liked: [], disliked: ['Cedar'] } });
    expect(explain(phone('Cedar', 'Max', '1500'), r)).toEqual({
      kind: 'excluded',
      reasons: ['more than one of your requirements'],
    });
  });

  it('names the platform preference once', () => {
    expect(explain(phone('Apple', 'Test', '700'), req({ must_haves: ['Android'] }))).toEqual({
      kind: 'excluded',
      reasons: ['your Android preference'],
    });
  });

  it('reports the aspect gap for a phone that fits but scores lower', () => {
    const result = explain(phone('Cedar', 'Dim', '500', { camera: 4 }));
    expect(result).toMatchObject({ kind: 'outscored', hasReviews: true });
    expect(formatWhyNot('Cedar Dim', result)).toContain('camera 4.0/10 against 9.0/10');
  });

  it('attributes a strong third phone of one brand to the diversity cap', () => {
    const sameBrand = [
      phone('Acme', 'A', '700', { camera: 9 }),
      phone('Acme', 'B', '690', { camera: 9 }),
    ];
    const third = phone('Acme', 'C', '680', { camera: 8.8 });
    const weaker = phone('Birch', 'Low', '600', { camera: 3 });
    const result = explainWhyNot({
      phone: third,
      picks: [...sameBrand, weaker],
      requirements: req(),
      defaultWeights: weights,
      exchangeRates: DEFAULT_EXCHANGE_RATES,
    });
    expect(result).toEqual({ kind: 'diversity' });
  });
});

describe('findPhoneByName', () => {
  const catalog = [
    phone('Acme', 'Nova 5', '500'),
    phone('Acme', 'Nova 5 Pro', '700'),
    phone('Birch', 'Leaf', '300'),
  ];

  it('prefers an exact model over longer names that contain it', () => {
    expect(findPhoneByName(catalog, 'nova 5')).toEqual({ phone: catalog[0] });
    expect(findPhoneByName(catalog, 'ACME Nova 5 Pro')).toEqual({ phone: catalog[1] });
  });

  it('asks when a partial name matches several phones', () => {
    expect(findPhoneByName(catalog, 'nova')).toEqual({
      candidates: ['Acme Nova 5', 'Acme Nova 5 Pro'],
    });
  });

  it('returns no candidates for an unknown phone', () => {
    expect(findPhoneByName(catalog, 'zzz')).toEqual({ candidates: [] });
  });
});
