/**
 * Recommendation pipeline orchestrator — one multi-turn recommendation request.
 *
 * `runRecommendationPipeline(input)` handles the full lifecycle of a single
 * `/api/recommend` call:
 *   1. Load session context (prior requirements + prior picks).
 *   2. Detect if the user is refining over prior picks (refine intent).
 *   3. Extract structured preferences from the user message via LLM.
 *   4. Load the active phone catalog with aspect scores.
 *   5. Either refine-rank over prior picks or run a fresh full-catalog rank.
 *   6. Return `{ kind: 'results', picks, ... }` or `{ kind: 'clarify', ... }`.
 *
 * No streaming — returns a fully-resolved result synchronously. All I/O
 * happens via injected `db` and `llm` parameters (no global singletons).
 *
 * Used by: `src/app/api/recommend/route.ts`.
 */
import type { Logger } from 'pino';

import { ASPECT_NAMES, RECOMMENDER_CLARIFY_THRESHOLD, type AspectName } from '@/lib/constants';
import type { StageTimer } from '@/lib/stage-timer';
import type { AppQueryDb } from '@/services/db/client';
import type { LlmProvider } from '@/services/llm/types';
import type { UserByokConfig } from '@/services/llm/keys/byok-parser';
import { latestAspectDefinitionsByAspect } from '@/services/scorecard/definitions';
import type { AspectDefinitionRow } from '@/services/scorecard/types';

import { getCachedRecommendationCatalog, shouldEmbedForRegion } from './catalog-cache';
import { getCachedAspectDefinitions } from './aspect-definitions-cache';
import { extractUserRequirements } from './extract-requirements';
import { loadExchangeRates } from '@/services/catalog/exchange-rates';
import { aspectsByWeight, rankCandidates, type RankResult, type ScoredCandidate } from './match';
import { detectRefineIntent } from './refine-intent';
import type { UserRequirements } from './requirements-schema';
export type { UserRequirements };
import { buildRecommenderQueryText } from './spec-embedding-text';
import { getLatestRecommendPickIds, getLatestRequirementsForSession } from './session';
import { unsupportedHardFeatures } from './hard-features';
import { evaluateRequestDomain } from './domain-gate';
import { enrichPicksWithTrace, type RecommendPickTrace } from './recommend-trace';
export type { RecommendPickTrace };

export type RecommendApiPick = {
  readonly phoneId: string;
  readonly slug: string;
  readonly brand: string;
  readonly model: string;
  readonly score: number;
  readonly summary: string;
  /** Postgres `msrp_usd` as string, or `null` */
  readonly msrpUsd: string | null;
  readonly localPrice: string | null;
  readonly localCurrency: string | null;
  /** `phones.image_url` */
  readonly imageUrl: string | null;
  /** Must-haves the catalog spec does not settle: the page says "couldn't confirm ...". Plan 35 WP-26. */
  readonly unconfirmedMustHaves?: readonly string[];
  /** Deal-breakers the spec cannot rule out. */
  readonly unverifiedDealBreakers?: readonly string[];
  readonly trace?: RecommendPickTrace;
};

export type RecommendPipelineResult =
  | {
      readonly kind: 'clarify';
      readonly requirements: UserRequirements;
      readonly clarifyingQuestion: string;
      readonly usage?: { readonly tokensIn: number; readonly tokensOut: number };
    }
  | {
      readonly kind: 'results';
      readonly requirements: UserRequirements;
      readonly picks: readonly RecommendApiPick[];
      readonly relaxed: readonly string[];
      /** `true` when this turn re-ranked the previous turn's picks instead of the full catalog. */
      readonly refined: boolean;
      /** `true` when all returned picks tie on score (within `SCORE_TIE_EPSILON`). */
      readonly scoresTied: boolean;
      /** `true` when none of the returned picks have real scorecard data. */
      readonly scorecardMissing: boolean;
      /** Top 1–2 aspect names driving the ranking, highest weight first. */
      readonly topAspects: readonly string[];
      readonly usage?: { readonly tokensIn: number; readonly tokensOut: number };
    };

export function buildDefaultAspectWeights(
  dbRows: readonly AspectDefinitionRow[],
): Map<AspectName, number> {
  const latest = latestAspectDefinitionsByAspect(dbRows);
  const raw = new Map<AspectName, number>();
  let sum = 0;
  for (const name of ASPECT_NAMES) {
    const d = latest.get(name);
    const w = d ? Number.parseFloat(d.defaultWeight) : 1 / ASPECT_NAMES.length;
    const safe = Number.isFinite(w) && w > 0 ? w : 1 / ASPECT_NAMES.length;
    raw.set(name, safe);
    sum += safe;
  }
  return new Map([...raw].map(([k, v]) => [k, v / sum]));
}

function hasActionableRecommendationInput(requirements: UserRequirements): boolean {
  const hasBudget =
    requirements.budget_usd?.max != null ||
    requirements.budget_usd?.min != null ||
    requirements.budget_local?.max != null ||
    requirements.budget_local?.min != null;
  const hasPreference =
    requirements.priorities.length > 0 ||
    requirements.use_cases.length > 0 ||
    requirements.must_haves.length > 0 ||
    requirements.brand_preference.liked.length > 0 ||
    requirements.brand_preference.disliked.length > 0 ||
    requirements.form_factor != null;

  return hasBudget && hasPreference;
}

function promoteRequirements(
  requirements: UserRequirements,
  options: { readonly forceAfterClarify: boolean },
): UserRequirements {
  if (!hasActionableRecommendationInput(requirements) && !options.forceAfterClarify) {
    return requirements;
  }

  return {
    ...requirements,
    confidence: Math.max(requirements.confidence, RECOMMENDER_CLARIFY_THRESHOLD),
    clarifying_question: undefined,
  };
}

export async function runRecommendationPipeline(input: {
  readonly db: AppQueryDb;
  readonly llm: LlmProvider;
  readonly sessionId: string;
  readonly userMessage: string;
  readonly regionCode?: string;
  readonly byok?: UserByokConfig | null;
  readonly serverMode?: 'fast' | 'deep';
  readonly isSubscriber?: boolean;
  readonly leaseId?: string | null;
  readonly log: Logger;
  readonly timer?: StageTimer;
}): Promise<RecommendPipelineResult> {
  const domainGate = evaluateRequestDomain(input.userMessage);
  if (!domainGate.isSmartphoneDomain) {
    const q =
      domainGate.message ??
      'RECSY is an independent recommendation engine dedicated exclusively to smartphones.';
    input.log.info(
      { reason: domainGate.rejectionReason },
      'recommender domain gate rejected request',
    );
    return {
      kind: 'clarify',
      requirements: {
        confidence: 0,
        clarifying_question: q,
        priorities: [],
        must_haves: [],
        deal_breakers: [],
        use_cases: [],
        brand_preference: { liked: [], disliked: [] },
        budget_usd: null,
        budget_local: null,
      },
      clarifyingQuestion: q,
    };
  }

  const [previous, priorPickIds] = await Promise.all([
    getLatestRequirementsForSession(input.db, input.sessionId),
    getLatestRecommendPickIds(input.db, input.sessionId),
  ]);

  const runExtract = () =>
    extractUserRequirements({
      llm: input.llm,
      userMessage: input.userMessage,
      previous,
      regionCode: input.regionCode ?? 'US',
      byok: input.byok,
      serverMode: input.serverMode,
      isSubscriber: input.isSubscriber,
    });

  const extracted = input.timer
    ? await input.timer.time('extract', runExtract)
    : await runExtract();

  const hadPriorClarify = previous != null && previous.confidence < RECOMMENDER_CLARIFY_THRESHOLD;
  const requirements = promoteRequirements(extracted, { forceAfterClarify: hadPriorClarify });
  const unsupported = unsupportedHardFeatures(requirements);
  if (unsupported.length) {
    return {
      kind: 'clarify',
      requirements,
      clarifyingQuestion: `I can't verify these required conditions from the available catalog: ${unsupported.join(', ')}. Can you specify a measurable requirement or explicitly relax these conditions?`,
    };
  }

  if (requirements.confidence < RECOMMENDER_CLARIFY_THRESHOLD) {
    const q =
      requirements.clarifying_question?.trim() ||
      'What budget works for you, and what is the single most important thing (camera, battery, gaming, etc.)?';
    input.log.info({ confidence: requirements.confidence, hadPriorClarify }, 'recommender clarify');
    return { kind: 'clarify', requirements, clarifyingQuestion: q };
  }

  const refineDetection = detectRefineIntent(input.userMessage);
  const refineEligible = refineDetection.refine && priorPickIds != null && priorPickIds.length > 0;

  // Parallel independent loads after requirements are extracted:
  // 1. Query embedding (if catalog has spec embeddings or on cold instance)
  // 2. Aspect definitions (cached, 10-minute TTL)
  // 3. Recommendation catalog (cached, 10-minute TTL)
  const qtext = buildRecommenderQueryText(requirements);
  const shouldEmbed = shouldEmbedForRegion(input.regionCode ?? 'US');
  const runEmbed = () =>
    input.llm.embed(
      [qtext],
      undefined,
      {
        area: 'Recommendation',
        feature: 'Semantic query embedding',
        source: '/api/recommend',
      },
      { taskType: 'RETRIEVAL_QUERY' },
    );

  const embedPromise = (
    shouldEmbed
      ? (input.timer ? input.timer.time('embed', runEmbed) : runEmbed()).then(
          (emb) => emb.embeddings[0],
        )
      : Promise.resolve(undefined)
  ).catch((err: unknown) => {
    input.log.warn({ err }, 'recommender query embedding failed, continuing without embedding');
    return undefined;
  });

  const runAspectDefs = () => getCachedAspectDefinitions(input.db);
  const runCatalog = () => getCachedRecommendationCatalog(input.db, input.regionCode ?? 'US');

  const [defRows, fullCatalog] = await Promise.all([
    input.timer ? input.timer.time('aspectDefs', runAspectDefs) : runAspectDefs(),
    input.timer ? input.timer.time('catalog', runCatalog) : runCatalog(),
  ]);

  const defaultW = buildDefaultAspectWeights(defRows);
  const hasSpecEmb = fullCatalog.some((c) => c.specEmbedding && c.specEmbedding.length > 0);
  let queryEmbedding: readonly number[] | undefined;

  if (hasSpecEmb) {
    queryEmbedding = await embedPromise;
  } else {
    if (shouldEmbed) {
      input.log.warn('recommender_embed_discarded');
    }
    input.log.info(
      'no phones.spec_embedding rows — skipping query embed (run pnpm spec-embed:backfill)',
    );
  }

  // Budgets are normalized with rates from the `exchange_rates` table (static table as fallback).
  const exchangeRates = await loadExchangeRates(input.db);

  let picks: readonly ScoredCandidate[] = [];
  let rankResult: RankResult | null = null;
  let refined = false;

  if (refineEligible) {
    const priorIdSet = new Set(priorPickIds);
    const narrowed = fullCatalog.filter((entry) => priorIdSet.has(entry.phoneId));
    if (narrowed.length > 0) {
      const runRankRefined = async () =>
        rankCandidates(narrowed, requirements, defaultW, {
          queryEmbedding,
          refined: true,
          exchangeRates,
        });
      const res = input.timer
        ? await input.timer.time('rank', runRankRefined)
        : await runRankRefined();

      if (res.picks.length > 0) {
        picks = res.picks;
        rankResult = res;
        refined = true;
        input.log.info(
          {
            priorCount: priorPickIds.length,
            narrowedCount: narrowed.length,
            refinePicks: picks.length,
            refineMatched: refineDetection.matched,
            scoresTied: res.scoresTied,
            scorecardMissing: res.scorecardMissing,
          },
          'recommender refine over prior picks',
        );
      }
    }
    if (!refined) {
      input.log.info(
        {
          priorCount: priorPickIds.length,
          narrowedCount: narrowed.length,
          refineMatched: refineDetection.matched,
        },
        'refine detected but prior picks did not survive filters — falling back to full catalog',
      );
    }
  }

  if (!refined) {
    const runRankFull = async () =>
      rankCandidates(fullCatalog, requirements, defaultW, { queryEmbedding, exchangeRates });
    const res = input.timer ? await input.timer.time('rank', runRankFull) : await runRankFull();
    picks = res.picks;
    rankResult = res;
  }

  // `rankResult` is populated whichever branch ran above.
  const result = rankResult!;
  const relaxed = result.relaxed;
  const topAspects = aspectsByWeight(result.weights).slice(0, 2);

  input.log.info(
    {
      pickCount: picks.length,
      relaxed,
      refined,
      scoresTied: result.scoresTied,
      scorecardMissing: result.scorecardMissing,
    },
    'recommender results',
  );

  const funnel = result.funnel ?? {
    catalogCount: fullCatalog.length,
    budgetEligibleCount: fullCatalog.length,
    specEligibleCount: picks.length,
    finalPicksCount: picks.length,
  };

  const enrichedPicks = await enrichPicksWithTrace({
    db: input.db,
    candidates: picks,
    catalog: fullCatalog,
    requirements,
    weights: result.weights,
    funnel,
  });

  return {
    kind: 'results',
    requirements,
    picks: enrichedPicks,
    relaxed,
    refined,
    scoresTied: result.scoresTied,
    scorecardMissing: result.scorecardMissing,
    topAspects,
  };
}
