/**
 * Unit tests for recommender match/rank/diversity logic (`match.ts`).
 *
 * Tests cover: hard filter gates (budget, must-have, deal-breaker),
 * weighted aspect scoring, spec-semantic bonus, tie detection,
 * scorecard-missing detection, brand-diversity cap, and `aspectsByWeight`
 * canonical ordering. All tests are pure — no DB, LLM, or network.
 */
import { describe, expect, it } from 'vitest';

import type { AspectName } from '@/lib/constants';

import type { PhoneCatalogEntry } from './catalog';
import {
  BAYESIAN_PRIOR_MEAN,
  buildSearchHaystack,
  calculateBayesianCalibratedScore,
  dealBreakerHit,
  mustHaveMatchRatio,
  passesHardFilters,
  pickDiverseTop,
  rankCandidates,
  resolveAspectWeights,
  specSemanticBonus,
  weightedAspectScore,
  type ScoredCandidate,
} from './match';
import type { UserRequirements } from './requirements-schema';

function entry(
  overrides: Partial<PhoneCatalogEntry> & Pick<PhoneCatalogEntry, 'slug'>,
): PhoneCatalogEntry {
  const scores = new Map<AspectName, number>([
    ['camera', 8],
    ['battery', 6],
    ['performance', 7],
    ['display', 7],
    ['build', 7],
    ['software', 7],
    ['value', 6],
  ]);
  return {
    phoneId: '00000000-0000-4000-8000-000000000001',
    brand: 'TestCo',
    model: 'X1',
    tagline: 'A phone',
    msrpUsd: '599.00',
    imageUrl: null,
    spec: null,
    specEmbedding: null,
    aspectScores: scores,
    launchDate: null,
    ...overrides,
  };
}

function spec(os: string): NonNullable<PhoneCatalogEntry['spec']> {
  return {
    display: {
      size_in: 6.4,
      resolution: '1080x2400',
      refresh_rate_hz: 120,
      panel_type: 'OLED',
      features: [],
    },
    chipset: 'Test Chip',
    ram_gb: 8,
    storage_options_gb: [128],
    rear_cameras: [{ type: 'main', mp: 50 }],
    front_camera: { mp: 12 },
    battery_mah: 4500,
    charging: { wired_w: 30, wireless_w: 15 },
    weight_g: 190,
    os,
    connectivity: { wifi: 'Wi-Fi 7', bluetooth: '5.4', nfc: true },
    colors: [],
    foldable: false,
    highlights: [],
  };
}

function req(partial: Partial<UserRequirements>): UserRequirements {
  return {
    budget_usd: null,
    priorities: [],
    must_haves: [],
    deal_breakers: [],
    use_cases: [],
    form_factor: undefined,
    brand_preference: { liked: [], disliked: [] },
    confidence: 0.9,
    ...partial,
  } as UserRequirements;
}

describe('hard feature verification', () => {
  const options = { relaxBudgetMax: false, ignoreFoldable: false };
  it('rejects unsupported mandatory features instead of quietly ranking them', () => {
    expect(
      passesHardFilters(
        entry({ slug: 'test', spec: spec('Android') }),
        req({ must_haves: ['titanium frame'] }),
        options,
      ),
    ).toBe(false);
  });
  it('keeps a phone whose spec does not say anything about NFC, and excludes one that says no', () => {
    const phone = entry({ slug: 'test', spec: spec('Android') });
    expect(passesHardFilters(phone, req({ must_haves: ['NFC'] }), options)).toBe(true);
    // Unknown is not absent (Plan 35 WP-26): no spec at all keeps the phone in, ranked lower.
    expect(passesHardFilters({ ...phone, spec: null }, req({ must_haves: ['NFC'] }), options)).toBe(
      true,
    );
    const noNfc = {
      ...phone,
      spec: { ...spec('Android'), connectivity: { ...spec('Android').connectivity, nfc: false } },
    };
    expect(passesHardFilters(noNfc, req({ must_haves: ['NFC'] }), options)).toBe(false);
  });
  it('requires positive wireless charging wattage', () => {
    const phone = entry({
      slug: 'test',
      spec: { ...spec('Android'), charging: { wired_w: 30, wireless_w: 0 } },
    });
    expect(passesHardFilters(phone, req({ must_haves: ['wireless charging'] }), options)).toBe(
      false,
    );
  });
});

const equalWeights = new Map<AspectName, number>(
  (['camera', 'battery', 'performance', 'display', 'build', 'software', 'value'] as const).map(
    (a) => [a, 1 / 7],
  ),
);

describe('match helpers', () => {
  it('buildSearchHaystack lowercases brand and highlights', () => {
    const e = entry({
      slug: 'a',
      brand: 'Acme',
      model: 'Z9',
      spec: {
        display: {
          size_in: 6.1,
          resolution: '1080x2400',
          refresh_rate_hz: 120,
          panel_type: 'OLED',
          features: [],
        },
        chipset: 'Q1',
        ram_gb: 8,
        storage_options_gb: [128],
        rear_cameras: [{ type: 'main', mp: 50 }],
        front_camera: { mp: 12 },
        battery_mah: 5000,
        charging: { wired_w: 30, wireless_w: 15 },
        weight_g: 190,
        os: 'Android',
        connectivity: { wifi: '7', bluetooth: '5.4', nfc: true },
        colors: [],
        foldable: false,
        highlights: ['Great Camera'],
      },
    });
    const h = buildSearchHaystack(e);
    expect(h).toContain('acme');
    expect(h).toContain('great camera');
  });

  it('passesHardFilters respects budget max', () => {
    const e = entry({ slug: 'x', msrpUsd: '800.00' });
    const r = req({ budget_usd: { max: 700, min: undefined } });
    expect(passesHardFilters(e, r, { relaxBudgetMax: false, ignoreFoldable: false })).toBe(false);
    expect(passesHardFilters(e, r, { relaxBudgetMax: true, ignoreFoldable: false })).toBe(true);
  });

  it('passesHardFilters treats explicit Android/iPhone must-haves as platform filters', () => {
    const android = entry({
      slug: 'pixel',
      brand: 'Google',
      model: 'Pixel',
      spec: spec('Android 15'),
    });
    const iphone = entry({
      slug: 'iphone',
      brand: 'Apple',
      model: 'iPhone 16',
      spec: spec('iOS 18'),
    });

    const androidReq = req({ must_haves: ['Android'] });
    expect(
      passesHardFilters(android, androidReq, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(true);
    expect(
      passesHardFilters(iphone, androidReq, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(false);

    const iosReq = req({ must_haves: ['iPhone'] });
    expect(
      passesHardFilters(iphone, iosReq, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(true);
    expect(
      passesHardFilters(android, iosReq, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(false);
  });

  it('tells the platform from the maker and the OS, not from words around them', () => {
    const passes = (e: PhoneCatalogEntry, platform: string) =>
      passesHardFilters(e, req({ must_haves: [platform] }), {
        relaxBudgetMax: false,
        ignoreFoldable: false,
      });
    const newMaker = entry({ slug: 'fp', brand: 'Fairphone', tagline: 'Loved in studios' });
    const appleWithoutOs = entry({ slug: 'ip', brand: 'Apple', model: 'iPhone 17 Pro Max' });

    expect(passes(newMaker, 'Android')).toBe(true);
    expect(passes(newMaker, 'iPhone')).toBe(false);
    expect(passes(appleWithoutOs, 'iPhone')).toBe(true);
    expect(passes(appleWithoutOs, 'Android')).toBe(false);
  });

  it('does not soft-penalize a platform must-have after applying the platform filter', () => {
    const google = entry({
      slug: 'pixel',
      brand: 'Google',
      model: 'Pixel',
      spec: null,
    });

    const baseline = rankCandidates([google], req({}), equalWeights);
    const android = rankCandidates([google], req({ must_haves: ['Android'] }), equalWeights);

    expect(android.picks).toHaveLength(1);
    expect(android.picks[0]?.score).toBeCloseTo(baseline.picks[0]?.score ?? 0, 5);
  });

  it('dealBreakerHit detects substring', () => {
    expect(dealBreakerHit('no headphone jack here', ['headphone'])).toBe(true);
    expect(dealBreakerHit('usb c only', ['headphone'])).toBe(false);
  });

  it('mustHaveMatchRatio counts matches', () => {
    expect(mustHaveMatchRatio('wireless charging and nfc', ['wireless', 'nfc'])).toBe(1);
    expect(mustHaveMatchRatio('wireless charging', ['wireless', '3.5mm'])).toBe(0.5);
  });

  it('resolveAspectWeights fills missing aspects from defaults', () => {
    const r = req({
      priorities: [{ aspect: 'camera', weight: 0.8 }],
    });
    const w = resolveAspectWeights(r, equalWeights);
    // Explicit camera weight is blended with defaulted axes (1/7 each).
    expect(w.get('camera') ?? 0).toBeGreaterThan(0.4);
    expect([...w.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });

  it('weightedAspectScore uses neutral 5 for missing aspects', () => {
    const scores = new Map<AspectName, number>([['camera', 10]]);
    const weights = new Map<AspectName, number>([
      ['camera', 0.5],
      ['battery', 0.5],
    ]);
    expect(weightedAspectScore(scores, weights)).toBe(7.5);
  });

  it('calculateBayesianCalibratedScore implements James-Stein shrinkage (WP-01)', () => {
    // Zero confidence or citations shrinks completely to neutral prior (5.0)
    const zeroConf = calculateBayesianCalibratedScore(10.0, 0.0);
    expect(zeroConf.calibratedScore).toBe(BAYESIAN_PRIOR_MEAN);

    const zeroCitations = calculateBayesianCalibratedScore(10.0, 0, true);
    expect(zeroCitations.calibratedScore).toBe(BAYESIAN_PRIOR_MEAN);

    // 5 pseudo-observations with 5 citations gives confidence 0.5 -> score 7.5
    const halfCitations = calculateBayesianCalibratedScore(10.0, 5, true);
    expect(halfCitations.confidence).toBe(0.5);
    expect(halfCitations.calibratedScore).toBe(7.5);

    // Full confidence preserves raw score
    const fullConf = calculateBayesianCalibratedScore(9.2, 1.0);
    expect(fullConf.calibratedScore).toBeCloseTo(9.2, 5);
  });

  it('normalizes local-currency budgets in resolveAspectWeights (V-02 fix)', () => {
    // ₹60,000 INR at 86.5 is ~$693 USD, which is NOT a flagship budget (< $800)
    const nonFlagship = req({
      budget_local: { min: 40000, max: 60000, currency: 'INR' },
    });
    const nonFlagshipWeights = resolveAspectWeights(nonFlagship, equalWeights);
    // Value aspect weight should NOT be zeroed out
    expect(nonFlagshipWeights.get('value')).toBeGreaterThan(0);

    // ₹100,000 INR at 86.5 is ~$1,156 USD, which IS a flagship budget (>= $800)
    const flagship = req({
      budget_local: { min: 80000, max: 100000, currency: 'INR' },
    });
    const flagshipWeights = resolveAspectWeights(flagship, equalWeights);
    // Value aspect weight should be zeroed out for flagship without explicit value priority
    expect(flagshipWeights.get('value')).toBe(0);
  });

  it('returns no picks and no relaxation when every phone is over budget', () => {
    const overBudget = entry({ slug: 'phone-over', msrpUsd: '800.00' });
    const requirement = req({ budget_usd: { max: 700 } });
    const ranked = rankCandidates([overBudget], requirement, equalWeights);
    expect(ranked.picks).toEqual([]);
    expect(ranked.relaxed).toEqual([]);
  });

  it('specSemanticBonus is zero without embeddings and positive when similar', () => {
    const e = entry({ slug: 's', specEmbedding: [1, 0, 0] });
    expect(specSemanticBonus(e, undefined)).toBe(0);
    expect(specSemanticBonus(e, [1, 0, 0])).toBeGreaterThan(0);
  });

  it('pickDiverseTop respects max per brand', () => {
    const base = {
      phoneId: 'x',
      model: 'm',
      tagline: null as string | null,
      msrpUsd: null as string | null,
      imageUrl: null as string | null,
      summary: '',
    };
    const ranked: ScoredCandidate[] = [
      { ...base, slug: 'a', brand: 'A', model: 'Alpha', score: 10 },
      { ...base, slug: 'b', brand: 'A', model: 'Beta', score: 9 },
      { ...base, slug: 'c', brand: 'A', model: 'Gamma', score: 8 },
      { ...base, slug: 'd', brand: 'B', model: 'Delta', score: 7 },
    ];
    const picked = pickDiverseTop(ranked, 3, 2);
    expect(picked.map((p) => p.slug)).toEqual(['a', 'b', 'd']);
  });

  it('passesHardFilters respects local budget (budget_local)', () => {
    const eLocal = entry({ slug: 'x', localPrice: '60000.00', localCurrency: 'INR' });
    const rLocalPass = req({ budget_local: { max: 70000, currency: 'INR' } });
    const rLocalFail = req({ budget_local: { max: 50000, currency: 'INR' } });

    expect(
      passesHardFilters(eLocal, rLocalPass, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(true);
    expect(
      passesHardFilters(eLocal, rLocalFail, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(false);
  });

  it('passesHardFilters respects availability gate (isAvailable)', () => {
    const available = entry({ slug: 'x', isAvailable: true });
    const unavailable = entry({ slug: 'y', isAvailable: false });
    const emptyReq = req({});

    expect(
      passesHardFilters(available, emptyReq, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(true);
    expect(
      passesHardFilters(unavailable, emptyReq, { relaxBudgetMax: false, ignoreFoldable: false }),
    ).toBe(false);
  });

  it('never recommends an unpriced or over-budget phone under a strict cap', () => {
    const missingPrice = entry({ slug: 'unknown', msrpUsd: null });
    const overBudget = entry({ slug: 'expensive', msrpUsd: '800.00' });
    const requirement = req({ budget_usd: { max: 300 } });
    expect(
      passesHardFilters(missingPrice, requirement, {
        relaxBudgetMax: false,
        ignoreFoldable: false,
      }),
    ).toBe(false);
    const ranked = rankCandidates([missingPrice, overBudget], requirement, equalWeights);
    expect(ranked.picks).toEqual([]);
    expect(ranked.relaxed).toEqual([]);
  });

  it('converts USD fallback prices against a local-currency budget correctly (WP-01)', () => {
    // $999 USD at 86.5 INR/USD is ~86,413 INR -> exceeds 50,000 INR -> rejected
    const expensivePhone = entry({ slug: 'expensive-usd', localPrice: null, msrpUsd: '999.00' });
    expect(
      passesHardFilters(expensivePhone, req({ budget_local: { max: 50000, currency: 'INR' } }), {
        relaxBudgetMax: false,
        ignoreFoldable: false,
      }),
    ).toBe(false);

    // $400 USD at 86.5 INR/USD is ~34,600 INR -> under 50,000 INR -> admitted!
    const affordablePhone = entry({ slug: 'affordable-usd', localPrice: null, msrpUsd: '400.00' });
    expect(
      passesHardFilters(affordablePhone, req({ budget_local: { max: 50000, currency: 'INR' } }), {
        relaxBudgetMax: false,
        ignoreFoldable: false,
      }),
    ).toBe(true);
  });

  it('normalizes cross-currency prices between EUR catalog entry and INR budget', () => {
    // 500 EUR / 0.92 = $543.48 USD * 86.5 = ~47,011 INR <= 60,000 INR -> admitted!
    const eurPhone = entry({ slug: 'eur-phone', localPrice: '500.00', localCurrency: 'EUR' });
    expect(
      passesHardFilters(eurPhone, req({ budget_local: { max: 60000, currency: 'INR' } }), {
        relaxBudgetMax: false,
        ignoreFoldable: false,
      }),
    ).toBe(true);

    // 800 EUR / 0.92 = $869.56 USD * 86.5 = ~75,217 INR > 60,000 INR -> rejected!
    const expensiveEurPhone = entry({
      slug: 'exp-eur',
      localPrice: '800.00',
      localCurrency: 'EUR',
    });
    expect(
      passesHardFilters(expensiveEurPhone, req({ budget_local: { max: 60000, currency: 'INR' } }), {
        relaxBudgetMax: false,
        ignoreFoldable: false,
      }),
    ).toBe(false);
  });

  it.each(['invalid', 'Infinity'])('rejects an unverifiable price of %s', (price) => {
    const options = { relaxBudgetMax: false, ignoreFoldable: false };
    expect(
      passesHardFilters(
        entry({ slug: 'usd', msrpUsd: price }),
        req({ budget_usd: { max: 1000 } }),
        options,
      ),
    ).toBe(false);
    expect(
      passesHardFilters(
        entry({ slug: 'local', localPrice: price, localCurrency: 'INR' }),
        req({ budget_local: { max: 50000, currency: 'INR' } }),
        options,
      ),
    ).toBe(false);
  });

  it('counts budget-eligible phones with the rates it was given, as ranking does', () => {
    // At the built-in 86.5 INR to the dollar this phone costs about 601 dollars; at 100 it costs 520.
    const phone = entry({ slug: 'inr', localPrice: '52000.00', localCurrency: 'INR' });
    const rates = { base: 'USD', rates: { USD: 1, INR: 100 } } as const;
    const result = rankCandidates(
      [phone],
      req({ budget_usd: { max: 550 } }),
      new Map<AspectName, number>([['camera', 1]]),
      { exchangeRates: rates },
    );
    expect(result.funnel?.budgetEligibleCount).toBe(1);
    expect(result.funnel?.specEligibleCount).toBe(1);
  });

  it('passesHardFilters enforces 3.5 year maximum age cutoff', () => {
    const refDate = new Date('2026-09-27T00:00:00Z');
    // 4 years old -> rejected
    const oldPhone = entry({ slug: 'old', launchDate: new Date('2022-09-01T00:00:00Z') });
    // 3 years old -> allowed (< 3.5 years)
    const threeYearOld = entry({ slug: 'three-yr', launchDate: new Date('2023-10-01T00:00:00Z') });
    // 1 year old -> allowed
    const recentPhone = entry({ slug: 'recent', launchDate: new Date('2025-09-01T00:00:00Z') });
    // Undated -> allowed
    const undatedPhone = entry({ slug: 'undated', launchDate: null });

    const emptyReq = req({});
    const opts = { relaxBudgetMax: false, ignoreFoldable: false, now: refDate };

    expect(passesHardFilters(oldPhone, emptyReq, opts)).toBe(false);
    expect(passesHardFilters(threeYearOld, emptyReq, opts)).toBe(true);
    expect(passesHardFilters(recentPhone, emptyReq, opts)).toBe(true);
    expect(passesHardFilters(undatedPhone, emptyReq, opts)).toBe(true);

    // Can be bypassed if ignoreMaxAge is set
    expect(passesHardFilters(oldPhone, emptyReq, { ...opts, ignoreMaxAge: true })).toBe(true);
  });

  it('rankCandidates boosts phones <= 2 years old over older phones with identical specs', () => {
    const refDate = new Date('2026-09-27T00:00:00Z');
    // Released 6 months ago (< 2 years)
    const freshPhone = entry({
      slug: 'fresh',
      brand: 'BrandA',
      launchDate: new Date('2026-03-01T00:00:00Z'),
    });
    // Released 3 years ago (> 2 years, < 3.5 years)
    const olderPhone = entry({
      slug: 'older',
      brand: 'BrandB',
      launchDate: new Date('2023-09-01T00:00:00Z'),
    });

    const result = rankCandidates([olderPhone, freshPhone], req({}), equalWeights, {
      now: refDate,
    });
    expect(result.picks.length).toBe(2);
    expect(result.picks[0]?.slug).toBe('fresh');
    expect(result.picks[1]?.slug).toBe('older');
    expect(result.picks[0]?.score).toBeGreaterThan(result.picks[1]?.score ?? 0);
  });

  it('pickDiverseTop prevents recommending older generation of the same phone lineage', () => {
    const s26Ultra: ScoredCandidate = {
      phoneId: '1',
      slug: 'samsung-galaxy-s26-ultra',
      brand: 'Samsung',
      model: 'Galaxy S26 Ultra',
      tagline: null,
      msrpUsd: '1299.00',
      imageUrl: null,
      score: 9.3,
      summary: 'Top Samsung',
    };
    const s25Ultra: ScoredCandidate = {
      phoneId: '2',
      slug: 'samsung-galaxy-s25-ultra',
      brand: 'Samsung',
      model: 'Galaxy S25 Ultra',
      tagline: null,
      msrpUsd: '1299.00',
      imageUrl: null,
      score: 9.25,
      summary: 'Older Samsung',
    };
    const iphone18ProMax: ScoredCandidate = {
      phoneId: '3',
      slug: 'apple-iphone-18-pro-max',
      brand: 'Apple',
      model: 'iPhone 18 Pro Max',
      tagline: null,
      msrpUsd: '1199.00',
      imageUrl: null,
      score: 9.4,
      summary: 'Top Apple',
    };
    const pixel10Pro: ScoredCandidate = {
      phoneId: '4',
      slug: 'google-pixel-10-pro',
      brand: 'Google',
      model: 'Pixel 10 Pro',
      tagline: null,
      msrpUsd: '999.00',
      imageUrl: null,
      score: 9.1,
      summary: 'Top Google',
    };

    const picks = pickDiverseTop([iphone18ProMax, s26Ultra, s25Ultra, pixel10Pro], 3, 2);
    expect(picks.map((p) => p.model)).toEqual([
      'iPhone 18 Pro Max',
      'Galaxy S26 Ultra',
      'Pixel 10 Pro',
    ]);
    expect(picks.some((p) => p.model === 'Galaxy S25 Ultra')).toBe(false);
  });

  it('resolveAspectWeights zeroes default value weight on flagship budgets when unrequested', () => {
    const defaultWeights = new Map<AspectName, number>([
      ['camera', 0.18],
      ['battery', 0.16],
      ['performance', 0.16],
      ['display', 0.14],
      ['value', 0.14],
      ['software', 0.12],
      ['build', 0.1],
    ]);

    const flagshipReq = req({
      budget_usd: { max: 1300 },
      priorities: [
        { aspect: 'camera', weight: 0.6 },
        { aspect: 'battery', weight: 0.4 },
      ],
    });

    const weights = resolveAspectWeights(flagshipReq, defaultWeights);
    expect(weights.get('value')).toBe(0);
    expect(weights.get('camera') ?? 0).toBeGreaterThan(0.3);
  });
});
