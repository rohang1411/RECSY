/**
 * Tests for the ranker evaluation: hand-worked persona cases over a four-phone catalog.
 *
 * Contents: feature status, requirement building, per-persona checks and the summary counts.
 *
 * Notes: No database. Every expected number below was counted by hand from the catalog in this file.
 *
 * Used by: `pnpm vitest run src/services/eval`.
 */
import { describe, expect, it } from 'vitest';

import { classifyHardFeature } from '@/services/recommender/hard-features';
import type { PhoneCatalogEntry } from '@/services/recommender/catalog';

import {
  evaluatePersona,
  featureStatus,
  FEATURE_TERMS,
  personaRequirements,
  summarizeRanker,
} from './ranker-eval';

const NOW = new Date('2026-12-01T00:00:00Z');

function phone(
  slug: string,
  opts: {
    brand?: string;
    price?: string | null;
    launch?: string;
    nfc?: boolean;
    wireless?: number;
    foldable?: boolean;
    noSpec?: boolean;
  },
): PhoneCatalogEntry {
  return {
    phoneId: slug,
    slug,
    brand: opts.brand ?? 'Acme',
    model: slug,
    launchDate: new Date(opts.launch ?? '2025-06-01T00:00:00Z'),
    tagline: null,
    msrpUsd: opts.price === undefined ? '500' : opts.price,
    imageUrl: null,
    spec: opts.noSpec
      ? null
      : ({
          display: { size_in: 6.5, resolution: '1x1', features: [] },
          chipset: 'x',
          ram_gb: 8,
          storage_options_gb: [128],
          battery_mah: 5000,
          charging: opts.wireless === undefined ? {} : { wireless_w: opts.wireless },
          connectivity: opts.nfc === undefined ? {} : { nfc: opts.nfc },
          colors: [],
          foldable: opts.foldable ?? false,
          highlights: [],
        } as unknown as PhoneCatalogEntry['spec']),
    specEmbedding: null,
    aspectScores: new Map(),
  };
}

// a: cheap, NFC yes. b: cheap, NFC says no. c: cheap, NFC missing. d: expensive, NFC yes.
// e: cheap, NFC yes but launched 5 years ago (too old for the ranker).
const a = phone('a', { price: '300', nfc: true });
const b = phone('b', { price: '350', nfc: false });
const c = phone('c', { price: '400' });
const d = phone('d', { price: '900', nfc: true });
const e = phone('e', { price: '250', nfc: true, launch: '2021-01-01T00:00:00Z' });
const catalog = [a, b, c, d, e];

const gold = {
  id: '0123456789ab',
  budget_max_usd: 500,
  hard_features: ['nfc'],
  priorities: [],
};

describe('featureStatus', () => {
  it('separates yes, no and a missing field', () => {
    expect(featureStatus(a, 'nfc')).toBe('yes');
    expect(featureStatus(b, 'nfc')).toBe('no');
    expect(featureStatus(c, 'nfc')).toBe('unknown');
    expect(featureStatus(phone('n', { noSpec: true }), 'nfc')).toBe('unknown');
  });

  it('reads wireless charging watts, and zero means no', () => {
    expect(featureStatus(phone('w1', { wireless: 15 }), 'wireless_charging')).toBe('yes');
    expect(featureStatus(phone('w0', { wireless: 0 }), 'wireless_charging')).toBe('no');
    expect(featureStatus(phone('wu', {}), 'wireless_charging')).toBe('unknown');
  });

  it('leaves features without a spec field unknown', () => {
    expect(featureStatus(a, 'network_5g')).toBe('unknown');
  });
});

describe('personaRequirements', () => {
  it('turns gold constraints into requirements with normalized priority weights', () => {
    const r = personaRequirements({
      id: '0123456789ab',
      budget_max_usd: 500,
      hard_features: ['nfc', 'wireless_charging'],
      platform: 'ios',
      foldable: false,
      priorities: ['battery', 'camera'],
    });
    expect(r.budget_usd).toEqual({ max: 500 });
    expect(r.must_haves).toEqual(['nfc', 'wireless charging', 'iPhone']);
    expect(r.form_factor).toEqual({ foldable: false });
    expect(r.priorities.map((p) => p.aspect)).toEqual(['battery', 'camera']);
    expect(r.priorities.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1, 10);
    expect(r.priorities[0]!.weight).toBeCloseTo(0.6, 10);
  });

  it('uses terms the production classifier maps back to the same feature', () => {
    for (const [feature, term] of Object.entries(FEATURE_TERMS)) {
      expect(classifyHardFeature(term), feature).toBe(feature);
    }
  });
});

describe('evaluatePersona', () => {
  it('counts feasible by spec, wrongly excluded by missing data, and ignores old and dear phones', () => {
    const r = evaluatePersona({
      id: 'p',
      gold,
      expectInfeasible: false,
      catalog,
      picks: [a],
      keeps: () => false,
      now: NOW,
    });
    // Feasible: only a (b says no, d is over budget, e is too old). c is undecidable: NFC unknown.
    expect(r.feasible).toBe(1);
    expect(r.undecidable).toBe(1);
    expect(r.wronglyExcluded).toBe(1);
    expect(r.violatingPicks).toBe(0);
    expect(r.unverifiedPicks).toBe(0);
  });

  it('does not call a phone wrongly excluded when the ranker keeps it', () => {
    const r = evaluatePersona({
      id: 'p',
      gold,
      expectInfeasible: false,
      catalog,
      picks: [a],
      keeps: () => true,
      now: NOW,
    });
    expect(r.undecidable).toBe(1);
    expect(r.wronglyExcluded).toBe(0);
  });

  it('flags picks that break a constraint and picks that cannot be confirmed', () => {
    const r = evaluatePersona({
      id: 'p',
      gold,
      expectInfeasible: false,
      catalog,
      picks: [a, b, c, d],
      keeps: () => false,
      now: NOW,
    });
    expect(r.violatingPicks).toBe(2); // b (no NFC) and d (over budget)
    expect(r.unverifiedPicks).toBe(1); // c
    expect(r.picks).toBe(4);
  });

  it('treats a missing price as unknown, not a pass', () => {
    const r = evaluatePersona({
      id: 'p',
      gold: { ...gold, hard_features: [] },
      expectInfeasible: false,
      catalog: [phone('x', { price: null })],
      picks: [phone('x', { price: null })],
      keeps: () => false,
      now: NOW,
    });
    expect(r.unverifiedPicks).toBe(1);
    expect(r.feasible).toBe(0);
  });

  it('applies platform and foldable constraints', () => {
    const iphone = phone('i', { brand: 'Apple', nfc: true });
    const fold = phone('f', { nfc: true, foldable: true });
    const r = evaluatePersona({
      id: 'p',
      gold: { ...gold, platform: 'ios', foldable: false },
      expectInfeasible: false,
      catalog: [iphone, fold, a],
      picks: [fold],
      keeps: () => false,
      now: NOW,
    });
    expect(r.feasible).toBe(1); // only the iPhone
    expect(r.violatingPicks).toBe(1);
  });
});

describe('summarizeRanker', () => {
  const mk = (over: Partial<ReturnType<typeof evaluatePersona>>) => ({
    id: 'x',
    expectInfeasible: false,
    picks: 0,
    pickSlugs: [] as string[],
    violatingPicks: 0,
    unverifiedPicks: 0,
    feasible: 0,
    wronglyExcluded: 0,
    undecidable: 0,
    ...over,
  });

  it('counts each rate over the right denominator', () => {
    const s = summarizeRanker(
      [
        mk({ picks: 2, pickSlugs: ['a', 'b'], violatingPicks: 1, feasible: 3 }),
        mk({ picks: 1, pickSlugs: ['a'], unverifiedPicks: 1, feasible: 1, wronglyExcluded: 2 }),
        mk({ picks: 0, feasible: 2 }),
        mk({ expectInfeasible: true, picks: 1, pickSlugs: ['c'], violatingPicks: 1 }),
        mk({ expectInfeasible: true, picks: 0 }),
      ],
      10,
    );
    expect(s.personas).toBe(5);
    expect(s.violation).toMatchObject({ ok: 2, total: 3 }); // personas with picks: 3 (incl. infeasible one)
    expect(s.unverified).toMatchObject({ ok: 1, total: 3 });
    expect(s.feasibleButEmpty).toMatchObject({ ok: 1, total: 3 });
    expect(s.infeasibleWithPicks).toMatchObject({ ok: 1, total: 2 });
    expect(s.wronglyExcludedPersonas).toMatchObject({ ok: 1, total: 5 });
    expect(s.wronglyExcludedPhones).toBe(2);
    expect(s.coverage).toEqual({ distinct: 3, catalog: 10 });
  });

  it('gives no rate when a denominator is empty', () => {
    const s = summarizeRanker([], 5);
    expect(s.violation.value).toBeNull();
    expect(s.coverage.distinct).toBe(0);
  });
});
