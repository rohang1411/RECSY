/**
 * Ranker evaluation on persona constraints: violations, empty results, wrongly excluded phones, coverage.
 *
 * Contents: `featureStatus`, `personaRequirements`, `evaluatePersona`, `summarizeRanker`, `FEATURE_TERMS`.
 *
 * Notes: Plan 35 WP-13. Each persona in the recommendation gold lists hard constraints (budget, hard features,
 * platform, foldable). The ranker is run on those constraints directly, so this isolates ranking from extraction,
 * and the picks are checked by a separate verifier here, against the same catalog specs. This verifier is a
 * regression guard on the filter path and on missing-data handling; it is not an independent source of truth about
 * phone specs, which come from the same catalog. Three-state feature checks (`yes`, `no`, `unknown`) separate a phone
 * that lacks a feature from a phone whose spec does not say. Before Plan 35 WP-26 the ranker treated unknown as a
 * failure. `undecidable` counts phones whose eligibility rests on unknown data (a catalog gap);
 * `wronglyExcluded` counts those the ranker also drops, so a nonzero value means it still treats unknown as
 * failure (Plan 35 N-13). The phone age limit of the
 * production ranker (3.5 years) is applied to the feasible set too, so age alone is not counted as an empty
 * result. The ranker is called as production does (no relaxation, equal aspect weights, no query embedding), so
 * the semantic bonus is absent; the rank function is injected so tests need no database.
 *
 * Used by: `scripts/eval-recommender.ts`.
 */
import type { AspectName } from '@/lib/constants';
import type { RecommendationGold } from '@/services/eval/gold/task-gold';
import type { PhoneCatalogEntry } from '@/services/recommender/catalog';
import type { UserRequirements } from '@/services/recommender/requirements-schema';

import { wilsonInterval } from '../run-record';

export type Status = 'yes' | 'no' | 'unknown';

/** Terms that `classifyHardFeature` maps to each feature name used in the gold. */
export const FEATURE_TERMS: Readonly<Record<string, string>> = {
  nfc: 'nfc',
  wireless_charging: 'wireless charging',
  headphone_jack: 'headphone jack',
  microsd_slot: 'microsd',
  network_5g: '5g',
  water_resistance: 'water resistance',
  esim: 'esim',
  telephoto_camera: 'telephoto camera',
  high_refresh_rate: 'high refresh rate',
};

const MAX_AGE_DAYS = 3.5 * 365.25;

/** Three-state feature check from the spec fields the ranker reads. A missing field is `unknown`, not `no`. */
export function featureStatus(entry: PhoneCatalogEntry, feature: string): Status {
  const spec = entry.spec;
  if (!spec) return 'unknown';
  const hl = spec.highlights ?? [];
  const conn = spec.connectivity as Record<string, unknown> | undefined;
  switch (feature) {
    case 'nfc':
      return spec.connectivity?.nfc === undefined
        ? 'unknown'
        : spec.connectivity.nfc
          ? 'yes'
          : 'no';
    case 'wireless_charging':
      return spec.charging?.wireless_w === undefined || spec.charging.wireless_w === null
        ? 'unknown'
        : spec.charging.wireless_w > 0
          ? 'yes'
          : 'no';
    case 'headphone_jack':
      if (conn?.jack_3_5mm !== undefined) return conn.jack_3_5mm ? 'yes' : 'no';
      return hl.some((h) => /\b(?:headphone jack|3\.5\s*mm)\b/i.test(h)) ? 'yes' : 'unknown';
    case 'microsd_slot':
      if (conn?.card_slot !== undefined) return conn.card_slot ? 'yes' : 'no';
      return hl.some((h) => /\b(?:microsd|card slot|expandable)\b/i.test(h)) ? 'yes' : 'unknown';
    case 'water_resistance':
      if (spec.ip_rating) return /\b(?:ip6[789]|ipx[78])\b/i.test(spec.ip_rating) ? 'yes' : 'no';
      return hl.some((h) => /\b(?:water resistant|waterproof|ip6[789]|ipx[78])\b/i.test(h))
        ? 'yes'
        : 'unknown';
    case 'telephoto_camera':
      if (!spec.rear_cameras || spec.rear_cameras.length === 0) return 'unknown';
      if (
        spec.rear_cameras.some(
          (c) =>
            c.type === 'telephoto' ||
            c.type === 'periscope' ||
            (c.zoom && /\b(?:[2-9]|\d{2,})x\b/i.test(c.zoom)),
        )
      )
        return 'yes';
      return spec.rear_cameras_complete ? 'no' : 'unknown';
    case 'high_refresh_rate':
      return spec.display?.refresh_rate_hz === undefined
        ? 'unknown'
        : spec.display.refresh_rate_hz >= 90
          ? 'yes'
          : 'no';
    default:
      // 5G and eSIM rest on brand, year and chipset heuristics in the ranker, so there is no field to call unknown.
      return 'unknown';
  }
}

const priceUsd = (e: PhoneCatalogEntry): number | null => {
  const n = e.msrpUsd == null ? NaN : Number.parseFloat(e.msrpUsd);
  return Number.isFinite(n) ? n : null;
};

const isIos = (e: PhoneCatalogEntry) =>
  e.brand.toLowerCase() === 'apple' || /iphone/i.test(e.model);

function checkEntry(entry: PhoneCatalogEntry, gold: RecommendationGold, now: Date) {
  const price = priceUsd(entry);
  const budget: Status =
    gold.budget_max_usd === undefined
      ? 'yes'
      : price === null
        ? 'unknown'
        : price <= gold.budget_max_usd
          ? 'yes'
          : 'no';
  const features = gold.hard_features.map((f) => featureStatus(entry, f));
  const platform: Status =
    gold.platform === undefined ? 'yes' : (gold.platform === 'ios') === isIos(entry) ? 'yes' : 'no';
  const foldable: Status =
    gold.foldable === undefined
      ? 'yes'
      : !entry.spec
        ? 'unknown'
        : Boolean(entry.spec.foldable) === gold.foldable
          ? 'yes'
          : 'no';
  const recent =
    !entry.launchDate || (now.getTime() - entry.launchDate.getTime()) / 86_400_000 <= MAX_AGE_DAYS;
  return { budget, features, platform, foldable, recent };
}

/** The requirements the ranker gets for a persona, built straight from the gold constraints. */
export function personaRequirements(gold: RecommendationGold): UserRequirements {
  const must = gold.hard_features.map((f) => FEATURE_TERMS[f] ?? f);
  if (gold.platform) must.push(gold.platform === 'ios' ? 'iPhone' : 'Android');
  const weights = [0.6, 0.4, 0.2];
  const priorities = gold.priorities.map((aspect, i) => ({
    aspect: aspect as AspectName,
    weight: weights[i] ?? 0.2,
  }));
  const sum = priorities.reduce((s, p) => s + p.weight, 0);
  return {
    budget_usd: gold.budget_max_usd ? { max: gold.budget_max_usd } : null,
    budget_local: null,
    priorities: priorities.map((p) => ({ ...p, weight: p.weight / (sum || 1) })),
    must_haves: must,
    deal_breakers: [],
    use_cases: [],
    brand_preference: { liked: [], disliked: [] },
    confidence: 1,
    clarifying_question: undefined,
    ...(gold.foldable !== undefined ? { form_factor: { foldable: gold.foldable } } : {}),
  };
}

export interface PersonaResult {
  readonly id: string;
  /** The gold marks the persona as having no feasible phone (unanswerable). */
  readonly expectInfeasible: boolean;
  readonly picks: number;
  readonly pickSlugs: readonly string[];
  /** Picks that fail a requested constraint outright (a `no`). */
  readonly violatingPicks: number;
  /** Picks whose spec is silent on a requested feature, so the constraint cannot be confirmed. */
  readonly unverifiedPicks: number;
  /** Phones that meet every constraint by spec and are recent enough. */
  readonly feasible: number;
  /** Phones that no spec rules out but whose spec is silent on a requested feature. */
  readonly undecidable: number;
  /** Undecidable phones that the ranker drops. */
  readonly wronglyExcluded: number;
}

export function evaluatePersona(input: {
  id: string;
  gold: RecommendationGold;
  expectInfeasible: boolean;
  catalog: readonly PhoneCatalogEntry[];
  picks: readonly PhoneCatalogEntry[];
  /** Whether the ranker keeps this phone as a candidate for the persona. */
  keeps: (entry: PhoneCatalogEntry) => boolean;
  now?: Date;
}): PersonaResult {
  const now = input.now ?? new Date();
  let feasible = 0;
  let undecidable = 0;
  let wrongly = 0;
  for (const e of input.catalog) {
    const c = checkEntry(e, input.gold, now);
    if (!c.recent || c.budget !== 'yes' || c.platform !== 'yes' || c.foldable !== 'yes') continue;
    if (c.features.every((s) => s === 'yes')) feasible += 1;
    else if (c.features.every((s) => s !== 'no')) {
      undecidable += 1;
      if (!input.keeps(e)) wrongly += 1;
    }
  }
  let violating = 0;
  let unverified = 0;
  for (const p of input.picks) {
    const c = checkEntry(p, input.gold, now);
    const all = [c.budget, c.platform, c.foldable, ...c.features];
    if (all.includes('no')) violating += 1;
    else if (all.includes('unknown')) unverified += 1;
  }
  return {
    id: input.id,
    expectInfeasible: input.expectInfeasible,
    picks: input.picks.length,
    pickSlugs: input.picks.map((p) => p.slug),
    violatingPicks: violating,
    unverifiedPicks: unverified,
    feasible,
    undecidable,
    wronglyExcluded: wrongly,
  };
}

export interface Rate {
  readonly ok: number;
  readonly total: number;
  readonly value: number | null;
  readonly ci95: [number, number] | null;
}
const rate = (ok: number, total: number): Rate =>
  total === 0
    ? { ok, total, value: null, ci95: null }
    : { ok, total, value: ok / total, ci95: wilsonInterval(ok, total) };

export interface RankerSummary {
  readonly personas: number;
  /** Among personas that returned picks: share with at least one pick that breaks a constraint. */
  readonly violation: Rate;
  /** Among personas that returned picks: share with at least one pick whose constraint cannot be confirmed. */
  readonly unverified: Rate;
  /** Among personas with a feasible phone by spec: share that got no picks. */
  readonly feasibleButEmpty: Rate;
  /** Among personas the gold marks infeasible: share that still got picks. */
  readonly infeasibleWithPicks: Rate;
  /** Share of personas with at least one wrongly excluded phone. */
  readonly wronglyExcludedPersonas: Rate;
  readonly wronglyExcludedPhones: number;
  /** Share of personas whose eligible set depends on missing spec data. */
  readonly undecidablePersonas: Rate;
  /** Distinct phones picked across personas, out of the catalog size. */
  readonly coverage: { distinct: number; catalog: number };
}

export function summarizeRanker(
  results: readonly PersonaResult[],
  catalogSize: number,
): RankerSummary {
  const withPicks = results.filter((r) => r.picks > 0);
  const feasibleSet = results.filter((r) => r.feasible > 0 && !r.expectInfeasible);
  const infeasible = results.filter((r) => r.expectInfeasible);
  return {
    personas: results.length,
    violation: rate(withPicks.filter((r) => r.violatingPicks > 0).length, withPicks.length),
    unverified: rate(withPicks.filter((r) => r.unverifiedPicks > 0).length, withPicks.length),
    feasibleButEmpty: rate(feasibleSet.filter((r) => r.picks === 0).length, feasibleSet.length),
    infeasibleWithPicks: rate(infeasible.filter((r) => r.picks > 0).length, infeasible.length),
    wronglyExcludedPersonas: rate(
      results.filter((r) => r.wronglyExcluded > 0).length,
      results.length,
    ),
    wronglyExcludedPhones: results.reduce((s, r) => s + r.wronglyExcluded, 0),
    undecidablePersonas: rate(results.filter((r) => r.undecidable > 0).length, results.length),
    coverage: { distinct: new Set(results.flatMap((r) => r.pickSlugs)).size, catalog: catalogSize },
  };
}
