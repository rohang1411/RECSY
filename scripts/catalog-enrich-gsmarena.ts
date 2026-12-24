#!/usr/bin/env tsx
/**
 * Catalog spec enrichment script.
 *
 * For each `pending_review` / `quarantine` candidate in the DB, this script
 * attempts to fetch structured specs from two free sources in priority order:
 *
 *   1. Wikipedia API (primary) - policy-compliant, no auth required, structured
 *      {{Infobox mobile phone}} wikitext converted to PhoneSpec via LLM.
 *   2. GSMArena (warm standby) - currently blocked by Cloudflare Turnstile, but
 *      kept in place so it activates automatically if access resumes.
 *
 * Both tiers share the same promotion/quarantine logic. Candidates are processed
 * in brand-priority order (Apple > Samsung > Nothing > OnePlus > vivo > Xiaomi)
 * so high-value phones are enriched first.
 *
 * Usage:
 *   pnpm catalog:enrich-gsmarena
 *   npm run catalog:enrich-gsmarena
 */
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { getDb } from '../src/services/db/client';
import { catalogCandidates, catalogRuns } from '../src/services/db/schema';
import { activeCatalogCandidateSql } from '../src/services/catalog/eligibility';
import {
  compareCatalogEnrichmentFairness,
  isCatalogRetryDue,
} from '../src/services/catalog/candidate-policy';
import {
  fetchGsmarenaSpecs,
  isGsmarenaCatalogAvailable,
} from '../src/services/catalog/adapters/gsmarena';
import {
  fetchWikipediaSpecs,
  checkWikipediaAvailability,
  type WikipediaDiagnostics,
} from '../src/services/catalog/adapters/wikipedia';
import {
  buildCanonicalKey,
  buildPromotionPlan,
  catalogReleaseRetryAfter,
  catalogReleaseTimestamp,
  hashJson,
  isFutureCatalogDate,
  isLikelyCatalogPhoneTitle,
  isMainstreamPriorityBrand,
  isWeakCatalogReleaseDate,
  normalizeIdentityText,
  phoneSpecToCatalogProjectionInput,
  promoteCatalogCandidate,
} from '../src/services/catalog';

const LOG = '[catalog:enrich]';

type CatalogCandidateRow = typeof catalogCandidates.$inferSelect;

interface CliArgs {
  readonly limit: number;
  readonly retryAll: boolean;
  readonly maxLlmCalls: number;
}

function parseArgs(argv: readonly string[]): CliArgs {
  let limit = 25;
  let retryAll = false;
  let maxLlmCalls = 5;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case '--limit':
        limit = parsePositiveInt(argv[++i], '--limit');
        break;
      case '--retry-all':
        retryAll = true;
        break;
      case '--max-llm-calls':
        maxLlmCalls = parseNonNegativeInt(argv[++i], '--max-llm-calls');
        break;
      case '--help':
      case '-h':
        console.log(
          'Usage: pnpm catalog:enrich-gsmarena [--limit 25] [--max-llm-calls 5] [--retry-all]',
        );
        process.exit(0);
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return { limit, retryAll, maxLlmCalls };
}

interface ResolvedCatalogCandidate {
  readonly row: CatalogCandidateRow;
  readonly brand: string;
  readonly model: string;
}

function cleanCandidateModel(model: string, brand: string): string {
  const regex = new RegExp(`^${brand}\\s+`, 'i');
  return model.replace(regex, '').trim();
}

function resolveBrandModel(c: CatalogCandidateRow): ResolvedCatalogCandidate | null {
  const id = c.normalizedIdentityJson;
  const claims = c.claimsJson;
  const brand =
    recordString(id, 'brand') ??
    recordString(claims, 'brand') ??
    inferBrandFromTitle(c.candidateTitle);
  const rawModel = recordString(id, 'model') ?? recordString(claims, 'model') ?? c.candidateTitle;
  const model = brand ? cleanCandidateModel(rawModel, brand) : rawModel;
  if (!brand || !model) return null;
  return { row: c, brand, model };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = getDb();

  // Check source availability upfront so disabled fallbacks don't spam logs.
  const [wikiAvailable, gsmarenaAvailable] = await Promise.all([
    checkWikipediaAvailability(),
    isGsmarenaCatalogAvailable(),
  ]);
  console.log(`${LOG} Wikipedia API available: ${wikiAvailable}`);
  console.log(`${LOG} GSMArena fallback available: ${gsmarenaAvailable}`);

  const candidates = await db
    .select()
    .from(catalogCandidates)
    .where(
      and(
        activeCatalogCandidateSql(),
        args.retryAll
          ? undefined
          : or(isNull(catalogCandidates.retryAfter), lte(catalogCandidates.retryAfter, new Date())),
        or(
          inArray(catalogCandidates.decision, ['pending_review', 'quarantine']),
          and(
            eq(catalogCandidates.status, 'promoted'),
            sql`'low_completeness' = any(${catalogCandidates.issueCodes})`,
            args.retryAll
              ? undefined
              : or(
                  isNull(catalogCandidates.retryAfter),
                  lte(catalogCandidates.retryAfter, new Date()),
                ),
          ),
        ),
      ),
    );

  const candidateRows = candidates
    .map(resolveBrandModel)
    .filter((candidate): candidate is ResolvedCatalogCandidate => candidate != null);
  const unreleasedCandidates = candidateRows.filter((candidate) =>
    isUnreleasedCandidate(candidate.row),
  );
  for (const candidate of unreleasedCandidates) {
    await markDeferredUnreleased(db, candidate.row);
  }

  const releasedRows = candidateRows.filter((candidate) => !isUnreleasedCandidate(candidate.row));
  const skippedNonPhones = releasedRows.filter((candidate) => !isLikelyPhoneCandidate(candidate));
  for (const candidate of skippedNonPhones) {
    await markSkippedNonPhone(db, candidate.row);
  }

  const retryEligibleRows = releasedRows.filter((candidate) => isRetryEligible(candidate, args));

  // Filter out candidates without brand/model and obvious non-phone devices,
  // Give unattempted and least-recently-attempted candidates a turn first;
  // brand priority and release recency break ties without starving other models.
  const pending = retryEligibleRows
    .filter(isLikelyPhoneCandidate)
    .sort((a, b) =>
      compareCatalogEnrichmentFairness(
        {
          ...a,
          attempts: a.row.attempts,
          lastDecisionAt: a.row.lastDecisionAt,
          launchDate: candidateReleaseValue(a.row),
        },
        {
          ...b,
          attempts: b.row.attempts,
          lastDecisionAt: b.row.lastDecisionAt,
          launchDate: candidateReleaseValue(b.row),
        },
      ),
    )
    .slice(0, args.limit);

  if (pending.length === 0) {
    console.log(
      `${LOG} No pending candidates to enrich. Skipped=${skippedNonPhones.length}, Deferred=${unreleasedCandidates.length}`,
    );
    return;
  }

  console.log(
    `${LOG} Processing ${pending.length} candidates in fair retry order (brand and recency break ties).`,
  );

  const [run] = await db
    .insert(catalogRuns)
    .values({
      kind: 'manual',
      status: 'running',
      stage: 'import_promote',
      maxLlmCalls: args.maxLlmCalls,
      checkpointJson: {
        script: 'catalog-enrich',
        sources: ['wikipedia', 'gsmarena'],
        wikiAvailable,
        gsmarenaAvailable,
        deferredUnreleased: unreleasedCandidates.length,
      },
    })
    .returning({ id: catalogRuns.id });

  let updated = 0;
  let promoted = 0;
  let quarantined = 0;
  let needsEnrichment = 0;
  const skipped = skippedNonPhones.length;
  let deferred = unreleasedCandidates.length;
  let llmCalls = 0;
  let wikiHits = 0;
  let gsmarenaHits = 0;
  let budgetDeferred = 0;

  for (const candidate of pending) {
    const brand = candidate.brand;
    const model = candidate.model;
    await db
      .update(catalogCandidates)
      .set({
        attempts: sql`${catalogCandidates.attempts} + 1`,
        lastRunId: run?.id,
        updatedAt: new Date(),
        lastDecisionAt: new Date(),
        retryAfter: catalogReleaseRetryAfter(null),
      })
      .where(eq(catalogCandidates.id, candidate.row.id));
    console.log(`${LOG} [${brand} ${model}] Fetching specs...`);

    let spec = null;
    let sourceKey = 'unknown';
    let wikipediaDiagnostics: WikipediaDiagnostics | null = null;
    let wikipediaReleaseDate: string | undefined;

    // -----------------------------------------------------------------------
    // Tier 1: Wikipedia API
    // -----------------------------------------------------------------------
    if (wikiAvailable) {
      const wikipediaResult = await fetchWikipediaSpecs(brand, model, {
        allowLlm: llmCalls < args.maxLlmCalls,
      });
      wikipediaDiagnostics = wikipediaResult.diagnostics;
      spec = wikipediaResult.spec;
      wikipediaReleaseDate = wikipediaResult.releaseDate;
      if (wikipediaDiagnostics.llmAttempted) {
        llmCalls++;
        if (run) {
          await db
            .update(catalogRuns)
            .set({ llmCallCount: llmCalls })
            .where(eq(catalogRuns.id, run.id));
        }
      }
      if (spec) {
        wikiHits++;
        sourceKey = 'wikipedia_infobox';
        console.log(`  -> Found on Wikipedia`);
      } else if (wikipediaDiagnostics.failureReason === 'llm-budget') {
        console.log('  -> Infobox found; structured extraction deferred by the LLM budget.');
      } else if (gsmarenaAvailable) {
        console.log(`  -> Not found on Wikipedia; trying GSMArena fallback...`);
      } else {
        console.log(`  -> Not found on Wikipedia; GSMArena fallback unavailable.`);
      }
    }

    // -----------------------------------------------------------------------
    // Tier 2: GSMArena (warm standby - may be blocked by Cloudflare Turnstile)
    // -----------------------------------------------------------------------
    if (!spec && gsmarenaAvailable && llmCalls < args.maxLlmCalls) {
      spec = await fetchGsmarenaSpecs(brand, model, {
        onLlmAttempt: () => {
          llmCalls++;
        },
      });
      if (spec) {
        gsmarenaHits++;
        sourceKey = 'gsmarena_specs';
        if (run) {
          await db
            .update(catalogRuns)
            .set({ llmCallCount: llmCalls })
            .where(eq(catalogRuns.id, run.id));
        }
        console.log(`  -> Found on GSMArena`);
      } else {
        const decision = shouldDeferNoSourceCandidate(candidate)
          ? 'deferred(speculative_candidate)'
          : 'quarantined(spec_source_not_found)';
        logCandidateDiagnostics(candidate, wikipediaDiagnostics, [], decision);
        if (shouldDeferNoSourceCandidate(candidate)) {
          deferred++;
          await markSpeculativeNoSpecSourceFound(db, candidate.row);
        } else {
          quarantined++;
          await markNoSpecSourceFound(db, candidate.row);
        }
        continue;
      }
    }

    if (!spec && wikipediaDiagnostics?.failureReason === 'llm-budget') {
      budgetDeferred++;
      await markLlmBudgetExhausted(db, candidate.row);
      continue;
    }

    if (!spec) {
      const decision = shouldDeferNoSourceCandidate(candidate)
        ? 'deferred(speculative_candidate)'
        : 'quarantined(spec_source_not_found)';
      logCandidateDiagnostics(candidate, wikipediaDiagnostics, [], decision);
      if (shouldDeferNoSourceCandidate(candidate)) {
        deferred++;
        await markSpeculativeNoSpecSourceFound(db, candidate.row);
      } else {
        quarantined++;
        await markNoSpecSourceFound(db, candidate.row);
      }
      continue;
    }

    // -----------------------------------------------------------------------
    // Promote the candidate using whatever spec we obtained
    // -----------------------------------------------------------------------
    const record = {
      sourceKey,
      sourceType: 'article' as const,
      sourceTier: 'T2' as const,
      brand,
      model,
      // Only a source that states a release date gives one. A video's publish date is not a launch date.
      launchDate: statedReleaseDate(candidate.row) ?? wikipediaReleaseDate,
      spec: phoneSpecToCatalogProjectionInput(spec),
    };

    const canonicalKey = buildCanonicalKey({ brand, model, launchDate: record.launchDate });
    const claimsJson = { promotion: record };

    const plan = buildPromotionPlan({
      sourceKey,
      externalId: candidate.row.externalId ?? candidate.row.stableKey,
      sourceUrl: candidate.row.sourceUrl ?? undefined,
      canonicalKey,
      claimsJson,
    });
    const coreIncomplete = isCoreIncompletePlan(plan.issues);
    const missingCore = missingCoreFieldsFromIssues(plan.issues);
    const decision = plan.ok
      ? 'ready_to_promote'
      : coreIncomplete
        ? 'pending_review(core_spec_incomplete)'
        : `quarantined(${plan.issues[0]?.code ?? 'validation_failed'})`;
    logCandidateDiagnostics(candidate, wikipediaDiagnostics, missingCore, decision);

    await db
      .update(catalogCandidates)
      .set({
        claimsJson,
        contentHash: hashJson(claimsJson),
        decision: plan.ok ? 'promote' : coreIncomplete ? 'pending_review' : 'quarantine',
        status: plan.ok ? 'ready_to_promote' : coreIncomplete ? 'discovered' : 'quarantined',
        issueCodes: plan.ok
          ? []
          : [
              ...new Set([
                ...plan.issues.map((i) => i.code),
                ...(coreIncomplete ? ['needs_enrichment', 'core_spec_incomplete'] : []),
              ]),
            ],
        retryAfter: plan.ok ? null : catalogReleaseRetryAfter(null),
        lastDecisionAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(catalogCandidates.id, candidate.row.id));

    updated++;

    if (plan.ok) {
      const result = await promoteCatalogCandidate(db, candidate.row.id, { updateExisting: true });
      if (result.action === 'created' || result.action === 'updated') {
        promoted++;
        console.log(`  -> Promoted to catalog (action=${result.action})`);
      }
    } else {
      if (coreIncomplete) {
        needsEnrichment++;
        console.log(
          `  -> Source found but core spec is incomplete: ${plan.issues.map((i) => i.code).join(', ')}`,
        );
        continue;
      }
      quarantined++;
      console.log(`  -> Blocked by validation: ${plan.issues.map((i) => i.code).join(', ')}`);
    }
  }

  if (run) {
    await db
      .update(catalogRuns)
      .set({
        status: 'success',
        stage: 'done',
        updatedCount: updated,
        skippedCount: skipped + budgetDeferred,
        quarantinedCount: quarantined,
        llmCallCount: llmCalls,
        finishedAt: sql`now()`,
      })
      .where(eq(catalogRuns.id, run.id));
  }

  console.log(
    `${LOG} Done. Updated=${updated}, Promoted=${promoted}, Quarantined=${quarantined}, ` +
      `NeedsEnrichment=${needsEnrichment}, Skipped=${skipped}, Deferred=${deferred}, BudgetDeferred=${budgetDeferred}, LLM Calls=${llmCalls}, Wikipedia Hits=${wikiHits}, GSMArena Hits=${gsmarenaHits}`,
  );
}

function parsePositiveInt(value: string | undefined, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${flag}`);
  }
  return parsed;
}

function parseNonNegativeInt(value: string | undefined, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${flag}`);
  }
  return parsed;
}

function isLikelyPhoneCandidate(candidate: ResolvedCatalogCandidate): boolean {
  return (
    isLikelyCatalogPhoneTitle(candidate.row.candidateTitle) &&
    isLikelyCatalogPhoneTitle(candidate.model)
  );
}

/** A release date a source states for the phone, leaving out "expected ..." and bare years. */
function statedReleaseDate(candidate: CatalogCandidateRow): string | undefined {
  return releaseEvidence(candidate).find(
    (value) =>
      !isWeakCatalogReleaseDate(value) &&
      !/^20\d{2}$/.test(value.trim()) &&
      catalogReleaseTimestamp(value) > 0,
  );
}

/** How recent a candidate is, for ordering and retry only: falls back to when it was mentioned. */
function candidateReleaseValue(candidate: CatalogCandidateRow): string | undefined {
  const normalized = candidate.normalizedIdentityJson;
  const raw = candidate.rawCandidateJson;
  const claims = candidate.claimsJson;
  return (
    recordString(normalized, 'launchDate') ??
    recordString(normalized, 'releaseDate') ??
    recordString(raw, 'launchDate') ??
    recordString(raw, 'releaseDate') ??
    recordString(raw, 'releasedAt') ??
    recordString(raw, 'publishedAt') ??
    recordString(claims, 'publishedAt') ??
    recordString(claims, 'discoveredAt')
  );
}

function isUnreleasedCandidate(candidate: CatalogCandidateRow): boolean {
  return isFutureCatalogDate(candidateReleaseValue(candidate)) || hasWeakReleaseEvidence(candidate);
}

function isRetryEligible(candidate: ResolvedCatalogCandidate, args: CliArgs): boolean {
  if (args.retryAll) return true;
  return isCatalogRetryDue(candidate.row.retryAfter);
}

function isCoreIncompletePlan(issues: readonly { severity: string; code: string }[]): boolean {
  const blockers = issues.filter((issue) => issue.severity === 'blocker');
  return blockers.length > 0 && blockers.every((issue) => issue.code === 'missing_spec_field');
}

function missingCoreFieldsFromIssues(
  issues: readonly { code: string; fieldPath?: string }[],
): string[] {
  return [
    ...new Set(
      issues
        .filter((issue) => issue.code === 'missing_spec_field')
        .map((issue) => issue.fieldPath)
        .filter((fieldPath): fieldPath is string => Boolean(fieldPath)),
    ),
  ];
}

function logCandidateDiagnostics(
  candidate: ResolvedCatalogCandidate,
  diagnostics: WikipediaDiagnostics | null,
  missingCore: readonly string[],
  decision: string,
): void {
  const query = diagnostics?.queriesTried.join('|') || 'none';
  const article = diagnostics?.matchedTitle ?? 'none';
  const infobox = diagnostics?.infobox ?? 'no-article';
  const specFields = diagnostics?.specFieldCount ?? 0;
  console.log(
    `${LOG} [${candidate.brand} ${candidate.model}] query=${query} article=${article} ` +
      `infobox=${infobox} specFields=${specFields} missingCore=[${missingCore.join(',')}] -> ${decision}`,
  );
}

function noReleaseDate(candidate: CatalogCandidateRow): boolean {
  return catalogReleaseTimestamp(candidateReleaseValue(candidate)) === 0;
}

function shouldDeferNoSourceCandidate(candidate: ResolvedCatalogCandidate): boolean {
  if (noReleaseDate(candidate.row)) return true;
  return hasWeakReleaseEvidence(candidate.row) && isMainstreamPriorityBrand(candidate.brand);
}

function inferBrandFromTitle(value: string): string | null {
  const normalized = normalizeIdentityText(value);
  for (const [needle, brand] of TITLE_BRAND_HINTS) {
    if (normalized === needle || normalized.startsWith(`${needle} `)) return brand;
  }
  return null;
}

function recordString(value: unknown, key: string): string | undefined {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const item = (value as Record<string, unknown>)[key];
  return typeof item === 'string' && item.trim() ? item.trim() : undefined;
}

async function markSkippedNonPhone(
  db: ReturnType<typeof getDb>,
  candidate: CatalogCandidateRow,
): Promise<void> {
  await db
    .update(catalogCandidates)
    .set({
      decision: 'skip',
      status: 'skipped',
      issueCodes: ['non_phone_device'],
      lastDecisionAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(catalogCandidates.id, candidate.id));
}

async function markDeferredUnreleased(
  db: ReturnType<typeof getDb>,
  candidate: CatalogCandidateRow,
): Promise<void> {
  const releaseValue = candidateReleaseValue(candidate);
  const weakRelease = hasWeakReleaseEvidence(candidate);
  await db
    .update(catalogCandidates)
    .set({
      decision: 'pending_review',
      status: 'failed_transient',
      issueCodes: weakRelease
        ? ['speculative_candidate', 'unreleased_candidate']
        : ['unreleased_candidate'],
      retryAfter: weakRelease
        ? new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
        : catalogReleaseRetryAfter(releaseValue),
      lastDecisionAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(catalogCandidates.id, candidate.id));
}

function releaseEvidence(candidate: CatalogCandidateRow): string[] {
  const raw = candidate.rawCandidateJson;
  const normalized = candidate.normalizedIdentityJson;
  return [
    recordString(raw, 'release_date'),
    recordString(raw, 'releaseDate'),
    recordString(raw, 'releasedAt'),
    recordString(raw, 'launchDate'),
    recordString(normalized, 'releaseDate'),
    recordString(normalized, 'launchDate'),
  ].filter((value): value is string => Boolean(value));
}

function hasWeakReleaseEvidence(candidate: CatalogCandidateRow): boolean {
  return releaseEvidence(candidate).some(
    (value) => isWeakCatalogReleaseDate(value) || /^20\d{2}$/.test(normalizeIdentityText(value)),
  );
}

async function markLlmBudgetExhausted(
  db: ReturnType<typeof getDb>,
  candidate: CatalogCandidateRow,
): Promise<void> {
  await db
    .update(catalogCandidates)
    .set({
      decision: candidate.decision ?? 'pending_review',
      status: candidate.status === 'promoted' ? 'promoted' : 'discovered',
      issueCodes: [...new Set([...candidate.issueCodes, 'llm_budget_exhausted'])],
      retryAfter: new Date(Date.now() + 24 * 60 * 60 * 1000),
      lastDecisionAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(catalogCandidates.id, candidate.id));
}

async function markNoSpecSourceFound(
  db: ReturnType<typeof getDb>,
  candidate: CatalogCandidateRow,
): Promise<void> {
  const retryAfter = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await db
    .update(catalogCandidates)
    .set({
      decision: 'quarantine',
      status: 'quarantined',
      issueCodes: ['spec_source_not_found'],
      retryAfter,
      lastDecisionAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(catalogCandidates.id, candidate.id));
}

async function markSpeculativeNoSpecSourceFound(
  db: ReturnType<typeof getDb>,
  candidate: CatalogCandidateRow,
): Promise<void> {
  await db
    .update(catalogCandidates)
    .set({
      decision: 'pending_review',
      status: 'failed_transient',
      issueCodes: ['speculative_candidate', 'spec_source_not_found'],
      retryAfter: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
      lastDecisionAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(catalogCandidates.id, candidate.id));
}

const TITLE_BRAND_HINTS: readonly (readonly [string, string])[] = [
  ['apple', 'Apple'],
  ['iphone', 'Apple'],
  ['samsung', 'Samsung'],
  ['galaxy', 'Samsung'],
  ['google', 'Google'],
  ['google pixel', 'Google'],
  ['pixel', 'Google'],
  ['nothing', 'Nothing'],
  ['nothing phone', 'Nothing'],
  ['cmf', 'Nothing'],
  ['cmf phone', 'Nothing'],
  ['oneplus', 'OnePlus'],
  ['oppo', 'OPPO'],
  ['realme', 'Realme'],
  ['vivo', 'vivo'],
  ['iqoo', 'vivo'],
  ['xiaomi', 'Xiaomi'],
  ['redmi', 'Xiaomi'],
  ['poco', 'Xiaomi'],
  ['motorola', 'Motorola'],
  ['moto', 'Motorola'],
  ['honor', 'Honor'],
  ['sony', 'Sony'],
  ['sony xperia', 'Sony'],
  ['xperia', 'Sony'],
  ['huawei', 'Huawei'],
  ['tecno', 'Tecno'],
  ['infinix', 'Infinix'],
  ['itel', 'itel'],
];

main().catch((err) => {
  console.error(`${LOG} FAILED`);
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
