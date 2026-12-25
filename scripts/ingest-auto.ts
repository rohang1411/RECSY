#!/usr/bin/env tsx
/**
 * Automated (tiered) ingestion entrypoint.
 *
 * Unlike `scripts/ingest.ts` which is interactive (`--phone <slug>`), this
 * script is designed for cron / GitHub Actions: it picks the set of phones
 * that are "due" based on `next_ingest_at`, honours freshness tiers, and
 * runs all relevant adapters with the Curator + Disambiguator wired in.
 *
 * Usage (local smoke-test):
 *   pnpm ingest:auto --tier hot --limit 5 --dry-run
 *
 * Usage (GitHub Actions, sharded):
 *   pnpm ingest:auto --tier hot --shard 0 --total-shards 4
 *
 * Exit codes:
 *   0 — at least one phone was processed (even with some per-source errors).
 *   1 — uncaught crash or every phone failed.
 *   2 — bad arguments.
 */
import { getDb } from '../src/services/db/client';
import { env } from '../src/env';
import { summarizeErrorChainForLogs } from '../src/lib/summarize-error';
import { describeMissingSchema, findMissingPublicSchema } from '../src/services/db/schema-guard';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { phones } from '../src/services/db/schema';
import {
  addAdapterReads,
  classifyIngestOutcome,
  unreadableSources,
  type AdapterReads,
} from '../src/services/ingest/outcome';
import { checkStorageBudget } from '../src/services/ingest/storage-budget';
import {
  ArticleAdapter,
  IngestOrchestrator,
  RedditAdapter,
  YouTubeChannelAdapter,
  getFailedCandidatesForPhone,
  markCrawlQueueDone,
  markCrawlQueueFailed,
  markCrawlQueueStarted,
  makeDbAliasLoader,
  makeDbPhoneLookup,
  makePoliteHttp,
  markIngested,
  pickPhones,
  pickQueuedCrawlItems,
  pickResumePhones,
  queuedItemsToCandidates,
  type IngestTier,
  type CreatorChannel,
  type PickedPhone,
  type QueuedCrawlItem,
  type SourceCandidate,
  type SourceType,
  type SubredditProfile,
} from '../src/services/ingest';
import { getLlm } from '../src/services/llm';
import { logger } from '../src/services/logger';
import { creatorProfiles, subredditProfiles } from '../src/services/db/schema';

interface CliArgs {
  tier: IngestTier | 'all';
  limit: number;
  dryRun: boolean;
  shard: number;
  totalShards: number;
  /** Per-phone, per-adapter discovery limit. */
  perPhoneLimit: number;
  /** Prioritise phones with recent quota/rate-limit failures. */
  resumeFailed: boolean;
  /** Lookback for resume failures (days). Default 7. */
  resumeWindowDays: number;
  /** Exit non-zero if the run processed phones but wrote zero content. */
  failOnZeroSuccess: boolean;
  /** Exit non-zero if any picked phones remained empty. */
  failOnEmpty: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: Partial<CliArgs> = {
    tier: 'all',
    limit: 25,
    dryRun: false,
    shard: 0,
    totalShards: 1,
    perPhoneLimit: 5,
    resumeFailed: false,
    resumeWindowDays: 7,
    failOnZeroSuccess: false,
    failOnEmpty: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--tier': {
        const v = argv[++i];
        if (v !== 'hot' && v !== 'warm' && v !== 'cold' && v !== 'all') {
          exitWithUsage(`Invalid --tier: ${v}`);
        }
        args.tier = v;
        break;
      }
      case '--limit':
        args.limit = Number(argv[++i]);
        if (!Number.isFinite(args.limit) || args.limit <= 0) {
          exitWithUsage('Invalid --limit');
        }
        break;
      case '--per-phone-limit':
        args.perPhoneLimit = Number(argv[++i]);
        if (!Number.isFinite(args.perPhoneLimit) || args.perPhoneLimit <= 0) {
          exitWithUsage('Invalid --per-phone-limit');
        }
        break;
      case '--shard':
        args.shard = Number(argv[++i]);
        if (!Number.isFinite(args.shard) || args.shard < 0) {
          exitWithUsage('Invalid --shard');
        }
        break;
      case '--total-shards':
        args.totalShards = Number(argv[++i]);
        if (!Number.isFinite(args.totalShards) || args.totalShards <= 0) {
          exitWithUsage('Invalid --total-shards');
        }
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--resume-failed':
        args.resumeFailed = true;
        break;
      case '--resume-window-days':
        args.resumeWindowDays = Number(argv[++i]);
        if (!Number.isFinite(args.resumeWindowDays) || args.resumeWindowDays <= 0) {
          exitWithUsage('Invalid --resume-window-days');
        }
        break;
      case '--fail-on-zero-success':
        args.failOnZeroSuccess = true;
        break;
      case '--fail-on-empty':
        args.failOnEmpty = true;
        break;
      case '-h':
      case '--help':
        printUsage();
        process.exit(0);
      default:
        exitWithUsage(`Unknown flag: ${a}`);
    }
  }
  if ((args.shard ?? 0) >= (args.totalShards ?? 1)) {
    exitWithUsage('--shard must be < --total-shards');
  }
  return args as CliArgs;
}

function printUsage(): void {
  console.log(
    [
      'Usage: pnpm ingest:auto [options]',
      '',
      'Options:',
      '  --tier hot|warm|cold|all   Restrict to a tier (default: all)',
      '  --limit N                  Max phones to process in this run (default: 25)',
      '  --per-phone-limit N        Max candidates per adapter per phone (default: 5)',
      '  --shard K                  Shard index (0-based, default: 0)',
      '  --total-shards N           Total shards (default: 1)',
      '  --dry-run                  Discover + fetch + chunk, skip embed/write',
      '  --resume-failed            Retry failed / incomplete / empty-corpus phones first',
      '  --resume-window-days N     Lookback for failure rows (default: 7)',
      '  --fail-on-zero-success     Exit 1 if the run writes no content for any phone',
      '  --fail-on-empty            Exit 1 if any picked phones remain empty',
      '  --help                     Print this message',
    ].join('\n'),
  );
}

function exitWithUsage(msg: string): never {
  console.error(`[ingest:auto] ${msg}\n`);
  printUsage();
  process.exit(2);
}

async function loadCreatorProfiles(db: ReturnType<typeof getDb>): Promise<CreatorChannel[]> {
  const rows = await db
    .select({
      platform: creatorProfiles.platform,
      externalId: creatorProfiles.externalId,
      handle: creatorProfiles.handle,
      trustWeight: creatorProfiles.trustWeight,
      status: creatorProfiles.status,
    })
    .from(creatorProfiles);
  return rows
    .filter((r) => r.status === 'active' && r.platform === 'youtube')
    .map((r) => ({
      handle: r.handle,
      channelId: r.externalId,
      trustWeight: r.trustWeight ? Number(r.trustWeight) : undefined,
    }));
}

async function loadSubredditProfiles(db: ReturnType<typeof getDb>): Promise<SubredditProfile[]> {
  const rows = await db
    .select({
      name: subredditProfiles.name,
      scope: subredditProfiles.scope,
      minScore: subredditProfiles.minScore,
      status: subredditProfiles.status,
    })
    .from(subredditProfiles);
  return rows
    .filter((r) => r.status === 'active')
    .map((r) => ({
      name: r.name,
      scope: r.scope === 'device' ? 'device' : 'general',
      minScore: r.minScore ?? 20,
    }));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const db = getDb();
  const missing = await findMissingPublicSchema(db, [
    { table: 'phones', columns: ['next_ingest_at', 'last_ingest_at', 'last_ingest_status'] },
    { table: 'phone_aliases' },
    { table: 'creator_profiles' },
    { table: 'subreddit_profiles' },
    { table: 'crawl_queue' },
    { table: 'source_phone_links' },
    {
      table: 'ingest_runs',
      columns: [
        'tier',
        'discovery_strategy',
        'rejected_reason',
        'stage',
        'error_code',
        'retry_after',
        'candidate_title',
      ],
    },
  ]);
  if (missing.length > 0) {
    console.warn(describeMissingSchema('ingest:auto', missing));
    process.exit(0);
  }
  const llm = getLlm();

  const http = makePoliteHttp({ db });
  const creators = await loadCreatorProfiles(db);
  const subs = await loadSubredditProfiles(db);

  // Load phone aliases once — the orchestrator caches internally for the run.
  const aliasLoader = makeDbAliasLoader(db);
  const aliases = await aliasLoader();

  const adapters = [
    new YouTubeChannelAdapter({
      http,
      creators,
      aliases,
    }),
    new ArticleAdapter({ http }),
    new RedditAdapter({
      subredditProfiles: subs,
      oauth:
        env.REDDIT_CLIENT_ID && env.REDDIT_CLIENT_SECRET
          ? {
              clientId: env.REDDIT_CLIENT_ID,
              clientSecret: env.REDDIT_CLIENT_SECRET,
            }
          : undefined,
    }),
  ];

  const orchestrator = new IngestOrchestrator({
    db,
    llm,
    adapters,
    aliasLoader: async () => aliases,
    phoneLookup: makeDbPhoneLookup(db),
  });

  const storage = await checkStorageBudget(db);
  console.log(`[ingest:auto] ${storage.message}`);
  if (!storage.withinBudget && !args.dryRun) process.exit(1);

  const tiers: IngestTier[] | undefined = args.tier === 'all' ? undefined : [args.tier];

  let picked: PickedPhone[];
  const resumeWindowMs = args.resumeWindowDays * 24 * 60 * 60 * 1000;
  const queuedItems = await pickQueuedCrawlItems(db, {
    tiers,
    limit: args.limit,
    shard: args.shard,
    totalShards: args.totalShards,
  });
  const queuedByPhone = groupQueuedItemsByPhone(queuedItems);

  if (args.resumeFailed) {
    const resumePhones = await pickResumePhones(db, {
      limit: args.limit,
      shard: args.shard,
      totalShards: args.totalShards,
      windowMs: resumeWindowMs,
    });

    if (resumePhones.length === 0) {
      console.log(
        '[ingest:auto] --resume-failed: no phones with retriable failures, incomplete status, or empty corpus',
      );
      console.log(
        '  Tip: phones may already have chunks, or failures are older than --resume-window-days.',
      );
      console.log('  Try: pnpm ingest:report   or   pnpm ingest:auto --limit 20');
      picked = await pickPhones(db, {
        tiers,
        limit: args.limit,
        shard: args.shard,
        totalShards: args.totalShards,
        onlyDue: false,
      });
    } else {
      console.log(
        `[ingest:auto] --resume-failed: ${resumePhones.length} phones to retry (failures / incomplete / empty corpus)`,
      );
      picked = resumePhones;
    }
  } else {
    picked = await pickPhones(db, {
      tiers,
      limit: args.limit,
      shard: args.shard,
      totalShards: args.totalShards,
    });
  }

  if (queuedByPhone.size > 0) {
    const queuedPhones = [...queuedByPhone.values()]
      .map((items) => items[0]?.phone)
      .filter((phone): phone is PickedPhone => Boolean(phone));
    const queuedPhoneIds = new Set(queuedPhones.map((phone) => phone.id));
    const merged = [...queuedPhones, ...picked.filter((phone) => !queuedPhoneIds.has(phone.id))];
    for (const [phoneId, items] of queuedByPhone) {
      if (!queuedPhoneIds.has(phoneId)) {
        const phone = items[0]?.phone;
        if (phone) merged.push(phone);
      }
    }
    picked = merged.slice(0, args.limit);
    console.log(
      `[ingest:auto] found ${queuedItems.length} due crawl_queue candidates across ${queuedByPhone.size} phones`,
    );
  }

  if (picked.length === 0) {
    console.log('[ingest:auto] no phones due this run');
    process.exit(0);
  }

  console.log(
    `[ingest:auto] picked ${picked.length} phones (tier=${args.tier}, shard=${args.shard}/${args.totalShards}, resume=${args.resumeFailed})`,
  );

  let successes = 0;
  let unchanged = 0;
  let failures = 0;
  let empty = 0;
  let outOfStorage = false;
  const reads = new Map<string, AdapterReads>();
  for (const phone of picked) {
    const headroom = await checkStorageBudget(db);
    if (!headroom.withinBudget && !args.dryRun) {
      console.error(`[ingest:auto] ${headroom.message}`);
      outOfStorage = true;
      break;
    }
    try {
      let candidatesByType: Partial<Record<SourceType, SourceCandidate[]>> | undefined;
      let adapterTypes: SourceType[] | undefined;
      const queuedForPhone = queuedByPhone.get(phone.id) ?? [];
      const discoveryStrategy: string =
        queuedForPhone.length > 0 ? 'crawl_queue' : args.resumeFailed ? 'resume' : 'tiered';

      if (args.resumeFailed) {
        const failed = await getFailedCandidatesForPhone(db, phone.id, {
          windowMs: resumeWindowMs,
        });
        if (failed.length > 0) {
          candidatesByType = {};
          const adaptersSeen = new Set<SourceType>();
          for (const fc of failed) {
            const type = fc.adapter as SourceType;
            adaptersSeen.add(type);
            if (!candidatesByType[type]) candidatesByType[type] = [];
            candidatesByType[type]!.push({
              url: fc.sourceUrl,
              title: fc.title,
              author: null,
              channel: null,
              language: 'en',
              publishedAt: null,
              raw: {},
            });
          }
          // We do NOT restrict adapterTypes to only adaptersSeen.
          // By allowing all adapters to run, adapters with injected failed candidates
          // will retry them, while remaining adapters can discover new content so the phone
          // is not starved of ingestion if a single source (e.g. YouTube transcript) is unavailable.
          logger.info(
            { phone: phone.slug, candidates: failed.length, adapters: [...adaptersSeen] },
            'resume: injecting known-failed candidates',
          );
        } else {
          logger.info(
            { phone: phone.slug },
            'resume: no failure rows for phone; running full discovery (e.g. empty corpus)',
          );
        }
      }

      if (queuedForPhone.length > 0) {
        if (!args.dryRun) {
          await markCrawlQueueStarted(
            db,
            queuedForPhone.map((item) => item.id),
          );
        }
        candidatesByType = mergeCandidatesByType(
          candidatesByType,
          queuedItemsToCandidates(queuedForPhone),
        );
        // Do NOT constrain adapterTypes to only queuedForPhone adapters.
        // Leaving adapterTypes unset allows the orchestrator to execute the injected
        // candidates on their adapter (e.g. YouTube) while running full discovery on
        // the remaining adapters (article, reddit) for multi-source coverage.
        logger.info(
          {
            phone: phone.slug,
            candidates: queuedForPhone.length,
            queuedAdapters: [...new Set(queuedForPhone.map((item) => item.adapter))],
          },
          'crawl_queue: injecting queued candidates',
        );
      }

      const summary = await orchestrator.ingestPhone(
        {
          id: phone.id,
          slug: phone.slug,
          brand: phone.brand,
          model: phone.model,
          launchDate: phone.launchDate,
        },
        {
          discover: { limit: args.perPhoneLimit },
          candidatesByType,
          adapterTypes,
          dryRun: args.dryRun,
          tier: phone.tier,
          discoveryStrategy,
        },
      );

      addAdapterReads(reads, summary.adapters);
      if (!args.dryRun && queuedForPhone.length > 0) {
        await reconcileCrawlQueueAfterRun(db, queuedForPhone, summary.adapters);
      }

      console.log(
        `  ${phone.slug} (${phone.tier})  sources=${summary.totals.sourcesWritten} ` +
          `chunks=${summary.totals.chunksWritten} rejected=${summary.totals.skippedRejected} ` +
          `unusable=${summary.totals.skippedUnusable} errors=${summary.totals.errors}`,
      );
      const wroteContent = summary.totals.chunksWritten > 0 || summary.totals.sourcesWritten > 0;
      const hasQuotaFailures = summary.adapters.some((a) =>
        a.errors.some((e) => /quota|RESOURCE_EXHAUSTED|daily request budget/i.test(e.error)),
      );
      const [corpus] = await db.execute<{ present: boolean }>(sql`select exists (
        select 1 from chunks c join sources s on s.id = c.source_id
        where c.phone_id = ${phone.id} and s.status = 'active'
      ) as present`);
      const lastIngestStatus = classifyIngestOutcome({
        ...summary.totals,
        hasActiveCorpus: corpus?.present ?? false,
        hasQuotaFailures,
      });

      if (!args.dryRun) {
        await db
          .update(phones)
          .set({ lastIngestStatus, updatedAt: sql`now()` })
          .where(eq(phones.id, phone.id));

        await markIngested(db, { phoneId: phone.id, tier: phone.tier });
        if (summary.totals.errors > 0) {
          await db
            .update(phones)
            .set({
              nextIngestAt: new Date(Date.now() + (hasQuotaFailures ? 24 : 6) * 60 * 60 * 1000),
            })
            .where(eq(phones.id, phone.id));
        }
        if (wroteContent) {
          // Nudge scorecard schedule — re-score 24h after fresh ingestion
          // Only bring forward, never push back a sooner deadline.
          if (summary.totals.chunksWritten > 0) {
            const nudgeTarget = new Date(Date.now() + 24 * 60 * 60 * 1000);
            await db
              .update(phones)
              .set({
                nextScorecardAt: nudgeTarget,
                updatedAt: sql`now()`,
              })
              .where(
                and(
                  eq(phones.id, phone.id),
                  or(isNull(phones.nextScorecardAt), gt(phones.nextScorecardAt, nudgeTarget)),
                ),
              );
          }
          successes += 1;
        } else if (lastIngestStatus === 'success') {
          // Nothing new, nothing wrong: the phone already has evidence.
          unchanged += 1;
        } else {
          empty += 1;
          logger.warn(
            {
              phone: phone.slug,
              tier: phone.tier,
              rejected: summary.totals.skippedRejected,
              unusable: summary.totals.skippedUnusable,
              errors: summary.totals.errors,
            },
            'no new usable evidence; next attempt scheduled with cooldown',
          );
        }
      } else {
        successes += 1;
      }
    } catch (err) {
      failures += 1;
      if (!args.dryRun) {
        await db
          .update(phones)
          .set({
            lastIngestAt: new Date(),
            lastIngestStatus: 'failed',
            nextIngestAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
            updatedAt: new Date(),
          })
          .where(eq(phones.id, phone.id));
      }
      const queuedForPhone = queuedByPhone.get(phone.id) ?? [];
      if (!args.dryRun && queuedForPhone.length > 0) {
        await markCrawlQueueFailed(
          db,
          queuedForPhone,
          err instanceof Error ? err.message : String(err),
        );
      }
      logger.error(
        { phone: phone.slug, err: err instanceof Error ? err.message : String(err) },
        'phone ingest failed',
      );
    }
  }

  console.log(
    `[ingest:auto] done successes=${successes} unchanged=${unchanged} empty=${empty} failures=${failures} total=${picked.length}`,
  );
  for (const source of unreadableSources(reads)) {
    // A GitHub Actions annotation, so it shows on the run page of an otherwise green run.
    console.log(
      `::warning title=Ingestion::no ${source.type} source could be read (${source.attempts} tried, 0 read)`,
    );
  }
  const shouldFail =
    outOfStorage || (failures > 0 && successes + unchanged + empty === 0)
      ? true
      : args.failOnZeroSuccess && successes === 0 && picked.length > 0
        ? true
        : args.failOnEmpty && empty > 0
          ? true
          : false;
  process.exit(shouldFail ? 1 : 0);
}

function groupQueuedItemsByPhone(
  items: readonly QueuedCrawlItem[],
): Map<string, QueuedCrawlItem[]> {
  const grouped = new Map<string, QueuedCrawlItem[]>();
  for (const item of items) {
    const current = grouped.get(item.phone.id) ?? [];
    current.push(item);
    grouped.set(item.phone.id, current);
  }
  return grouped;
}

function mergeCandidatesByType(
  a: Partial<Record<SourceType, SourceCandidate[]>> | undefined,
  b: Partial<Record<SourceType, SourceCandidate[]>>,
): Partial<Record<SourceType, SourceCandidate[]>> {
  const merged: Partial<Record<SourceType, SourceCandidate[]>> = { ...(a ?? {}) };
  for (const [type, candidates] of Object.entries(b) as Array<[SourceType, SourceCandidate[]]>) {
    merged[type] = [...(merged[type] ?? []), ...candidates];
  }
  return merged;
}

async function reconcileCrawlQueueAfterRun(
  db: ReturnType<typeof getDb>,
  items: readonly QueuedCrawlItem[],
  adapters: Awaited<ReturnType<IngestOrchestrator['ingestPhone']>>['adapters'],
): Promise<void> {
  const failed: QueuedCrawlItem[] = [];
  const done: string[] = [];

  for (const item of items) {
    const adapter = adapters.find((a) => a.type === item.adapter);
    const error = adapter?.errors.find((e) => e.url === item.url);
    if (error) failed.push(item);
    else done.push(item.id);
  }

  await markCrawlQueueDone(db, done);
  if (failed.length > 0) {
    await markCrawlQueueFailed(
      db,
      failed,
      failed
        .map((item) => {
          const adapter = adapters.find((a) => a.type === item.adapter);
          const error = adapter?.errors.find((e) => e.url === item.url);
          return `${item.url}: ${error?.error ?? 'unknown queue candidate failure'}`;
        })
        .join('\n'),
    );
  }
}

main().catch((err) => {
  logger.error({ err: summarizeErrorChainForLogs(err) }, 'ingest:auto crashed');
  console.error('[ingest:auto] FAILED');
  console.error(summarizeErrorChainForLogs(err));
  process.exit(1);
});
