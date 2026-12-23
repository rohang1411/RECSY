/**
 * "Why not this phone?": explain a phone's absence from the picks using the ranker itself (Plan 35 WP-43).
 *
 * Contents: `explainWhyNot`, `findPhoneByName` and `formatWhyNot`.
 *
 * Notes: deterministic, no LLM. An excluding requirement is found by dropping one requirement at a time and asking
 * `passesHardFilters` again, so the answer cannot drift from the filters. Scores are compared without the query
 * embedding, and against today's catalog, so they can differ slightly from the original turn.
 *
 * Used by: `src/app/api/recommend/why-not/route.ts`.
 */
import type { AspectName } from '@/lib/constants';
import type { ExchangeRates } from '@/services/catalog/currency';

import type { PhoneCatalogEntry } from './catalog';
import { listConstraints } from './constraints';
import { aspectsByWeight, passesHardFilters, rankCandidates } from './match';
import type { UserRequirements } from './requirements-schema';

export type WhyNot =
  | { readonly kind: 'picked' }
  | { readonly kind: 'excluded'; readonly reasons: readonly string[] }
  | {
      readonly kind: 'outscored';
      readonly gaps: readonly { aspect: AspectName; phone: number; best: number }[];
      readonly hasReviews: boolean;
    }
  | { readonly kind: 'diversity' };

export interface WhyNotInput {
  readonly phone: PhoneCatalogEntry;
  readonly picks: readonly PhoneCatalogEntry[];
  readonly requirements: UserRequirements;
  readonly defaultWeights: ReadonlyMap<AspectName, number>;
  readonly exchangeRates: ExchangeRates;
  readonly now?: Date;
}

export function explainWhyNot(input: WhyNotInput): WhyNot {
  const { phone, picks, requirements, defaultWeights, exchangeRates, now } = input;
  if (picks.some((p) => p.phoneId === phone.phoneId)) return { kind: 'picked' };

  const options = { now, exchangeRates };
  const survives = (r: UserRequirements) =>
    rankCandidates([phone], r, defaultWeights, options).picks.length > 0;

  if (!survives(requirements)) {
    const reasons = listConstraints(requirements)
      .filter((c) => survives(c.remove(requirements)))
      .map((c) => c.reason);
    if (reasons.length === 0) {
      const oldButOtherwiseFine = passesHardFilters(phone, requirements, {
        relaxBudgetMax: false,
        ignoreFoldable: false,
        ignoreMaxAge: true,
        now,
        exchangeRates,
      });
      return {
        kind: 'excluded',
        reasons: [
          oldButOtherwiseFine
            ? 'its release date (older than the range we recommend)'
            : 'more than one of your requirements',
        ],
      };
    }
    return { kind: 'excluded', reasons };
  }

  const scoreOf = (entry: PhoneCatalogEntry) =>
    rankCandidates([entry], requirements, defaultWeights, options).picks[0];
  const mine = scoreOf(phone)!;
  const pickScores = picks.flatMap((p) => scoreOf(p)?.score ?? []);
  if (pickScores.length > 0 && mine.score > Math.min(...pickScores)) {
    // Scoring above a pick yet missing from a re-rank of picks plus this phone means the diversity cap dropped it.
    const rerank = rankCandidates([...picks, phone], requirements, defaultWeights, options).picks;
    if (!rerank.some((p) => p.phoneId === phone.phoneId)) return { kind: 'diversity' };
  }

  const { weights } = rankCandidates([phone], requirements, defaultWeights, options);
  const gaps = aspectsByWeight(weights)
    .slice(0, 3)
    .flatMap((aspect) => {
      const mineScore = phone.aspectScores.get(aspect);
      const bestScores = picks.flatMap((p) => p.aspectScores.get(aspect) ?? []);
      if (mineScore == null || bestScores.length === 0) return [];
      const best = Math.max(...bestScores);
      return best > mineScore ? [{ aspect, phone: mineScore, best }] : [];
    });
  return { kind: 'outscored', gaps, hasReviews: phone.aspectScores.size > 0 };
}

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9+]+/g, ' ')
    .trim();

/**
 * The catalog phone a user means by free text. An exact model or "brand model" wins; otherwise a single partial
 * match. Several partial matches return their names so the caller can ask.
 */
export function findPhoneByName<T extends { readonly brand: string; readonly model: string }>(
  catalog: readonly T[],
  text: string,
): { phone: T } | { candidates: string[] } {
  const wanted = normalise(text);
  const names = catalog.map((phone) => ({
    phone,
    full: normalise(`${phone.brand} ${phone.model}`),
    model: normalise(phone.model),
  }));
  const exact = names.find((n) => n.full === wanted || n.model === wanted);
  if (exact) return { phone: exact.phone };
  const partial = wanted ? names.filter((n) => ` ${n.full} `.includes(` ${wanted} `)) : [];
  if (partial.length === 1) return { phone: partial[0]!.phone };
  return { candidates: partial.slice(0, 5).map((n) => `${n.phone.brand} ${n.phone.model}`) };
}

export function formatWhyNot(name: string, result: WhyNot): string {
  switch (result.kind) {
    case 'picked':
      return `${name} is already in these picks.`;
    case 'excluded':
      return `${name} was left out because of ${result.reasons.join(' and ')}.`;
    case 'diversity':
      return `${name} fits and scores well. It was left out to avoid showing several near-identical phones from one brand or series.`;
    case 'outscored': {
      if (!result.hasReviews) {
        return `${name} meets your requirements, but has no reviewer scorecard yet, so it ranks below phones that do.`;
      }
      if (result.gaps.length === 0) {
        return `${name} meets your requirements and is close to these picks on what you care about. It ranked lower overall.`;
      }
      const gaps = result.gaps
        .map((g) => `${g.aspect} ${g.phone.toFixed(1)}/10 against ${g.best.toFixed(1)}/10`)
        .join(', ');
      return `${name} meets your requirements but scores lower on what you care about most: ${gaps}.`;
    }
  }
}
