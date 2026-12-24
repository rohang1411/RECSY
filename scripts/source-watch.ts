#!/usr/bin/env tsx
/**
 * source-watch.ts — Continuous Multi-Platform Source Scout (Plan 29 WP-02).
 *
 * Runs every 6 hours via GitHub Actions (`.github/workflows/source-watch.yml`).
 *
 * Polls the feeds listed in the creator and domain seeds (`scripts/seed/`), which this run also writes to the
 * database, so that a merged change to a channel or feed takes effect without a manual seeding step.
 *
 * Characteristics:
 *   - Metadata-only, zero LLM calls, zero expensive scrapers.
 *   - A feed that cannot be read is reported; the run exits 1 when that needs a person (see `assessFeeds`).
 *   - Longest-match-wins alias matching against phone_aliases.
 *   - Automatic temporal categorization (launch, long_term_6m, long_term_1y, comparison).
 *   - Pre-deduplication against `sources` and `crawl_queue`.
 *   - Autonomous new phone candidate staging (preserves creator-watch scout).
 *
 * Usage:
 *   pnpm exec tsx scripts/source-watch.ts [--dry-run] [--max-candidates N]
 */
import { eq, inArray } from 'drizzle-orm';

import { summarizeErrorChainForLogs } from '../src/lib/summarize-error';
import { getDb } from '../src/services/db/client';
import { describeMissingSchema, findMissingPublicSchema } from '../src/services/db/schema-guard';
import { crawlQueue, creatorProfiles, domainProfiles, sources } from '../src/services/db/schema';
import { stageUncatalogedPhones } from '../src/services/catalog/feed-scout';
import { makeDbAliasLoader, matchAliases } from '../src/services/ingest';
import {
  assessFeeds,
  fetchFeed,
  mapWithConcurrency,
  type FeedEntry,
  type FeedOutcome,
} from '../src/services/ingest/feeds';
import { logger } from '../src/services/logger';
import { CREATOR_SEEDS, seedCreatorProfiles } from './seed/creator-profiles';
import { DOMAIN_SEEDS, seedDomainProfiles } from './seed/domain-profiles';

interface CliArgs {
  readonly dryRun: boolean;
  readonly maxCandidates: number;
}

interface DiscoveredEntry extends FeedEntry {
  readonly platform: 'youtube' | 'article';
  readonly channelOrHost: string;
}

interface Feed {
  readonly name: string;
  readonly kind: 'youtube' | 'editorial';
  readonly url: string;
  readonly expectedAuthor?: string;
  /** Set for channels, whose `last_polled_at` records the last successful read. */
  readonly channelId?: string;
  readonly lastPolledAt?: Date | null;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { dryRun: false, maxCandidates: 10 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') {
      (args as { dryRun: boolean }).dryRun = true;
    } else if (a === '--max-candidates') {
      (args as { maxCandidates: number }).maxCandidates = Number(argv[++i]);
    } else if (a === '-h' || a === '--help') {
      console.log('Usage: pnpm exec tsx scripts/source-watch.ts [--dry-run] [--max-candidates N]');
      process.exit(0);
    }
  }
  return args;
}

function classifyTemporalCategory(
  title: string,
  matchCount: number,
): 'launch' | 'long_term_6m' | 'long_term_1y' | 'comparison' | 'general' {
  const lower = title.toLowerCase();
  if (
    lower.includes('6 month') ||
    lower.includes('3 month') ||
    lower.includes('long term') ||
    lower.includes('long-term')
  ) {
    return 'long_term_6m';
  }
  if (
    lower.includes('1 year') ||
    lower.includes('one year') ||
    lower.includes('revisited') ||
    lower.includes('still worth')
  ) {
    return 'long_term_1y';
  }
  if (
    lower.includes(' vs ') ||
    lower.includes(' versus ') ||
    lower.includes('compared') ||
    matchCount >= 2
  ) {
    return 'comparison';
  }
  if (
    lower.includes('review') ||
    lower.includes('camera test') ||
    lower.includes('battery test') ||
    lower.includes('unboxing')
  ) {
    return 'launch';
  }
  return 'general';
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const db = getDb();
  const log = logger.child({ script: 'source-watch' });

  const missing = await findMissingPublicSchema(db, [
    { table: 'phones' },
    { table: 'catalog_candidates' },
    { table: 'phone_aliases' },
    { table: 'creator_profiles' },
    { table: 'domain_profiles' },
    { table: 'crawl_queue' },
    { table: 'sources' },
  ]);
  if (missing.length > 0) {
    console.warn(describeMissingSchema('source-watch', missing));
    process.exit(0);
  }

  const aliasLoader = makeDbAliasLoader(db);
  const aliases = await aliasLoader();

  log.info('Polite source-watch starting across YouTube creators & tech publications...');

  // 1. The seeds are the list of feeds. The database keeps their state, and can disable one.
  if (!args.dryRun) {
    await seedCreatorProfiles(db);
    await seedDomainProfiles(db);
  }
  const creatorRows = await db
    .select({
      externalId: creatorProfiles.externalId,
      status: creatorProfiles.status,
      lastPolledAt: creatorProfiles.lastPolledAt,
    })
    .from(creatorProfiles)
    .where(eq(creatorProfiles.platform, 'youtube'));
  const domainRows = await db
    .select({ host: domainProfiles.host, status: domainProfiles.status })
    .from(domainProfiles);
  const channelState = new Map(creatorRows.map((row) => [row.externalId, row]));
  const disabledHosts = new Set(
    domainRows.filter((row) => row.status === 'disabled').map((row) => row.host),
  );

  const feeds: Feed[] = [];
  for (const seed of CREATOR_SEEDS) {
    const state = channelState.get(seed.externalId);
    if (seed.platform !== 'youtube' || seed.status === 'disabled') continue;
    if (state?.status === 'disabled') continue;
    feeds.push({
      name: seed.handle,
      kind: 'youtube',
      url: `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(seed.externalId)}`,
      expectedAuthor: seed.feedAuthor,
      channelId: seed.externalId,
      lastPolledAt: state?.lastPolledAt,
    });
  }
  for (const seed of DOMAIN_SEEDS) {
    if (!seed.rssFeedUrl || seed.status === 'disabled' || disabledHosts.has(seed.host)) continue;
    feeds.push({ name: seed.host, kind: 'editorial', url: seed.rssFeedUrl });
  }

  // 2. Poll them, a few at a time.
  const outcomes: (FeedOutcome & { readonly feed: Feed })[] = await mapWithConcurrency(
    feeds,
    6,
    async (feed) => ({
      feed,
      name: feed.name,
      kind: feed.kind,
      lastPolledAt: feed.lastPolledAt,
      result: await fetchFeed(feed),
    }),
  );
  const discovered: DiscoveredEntry[] = outcomes.flatMap(({ feed, result }) =>
    result.ok
      ? result.entries.map((entry) => ({
          ...entry,
          platform: feed.kind === 'youtube' ? ('youtube' as const) : ('article' as const),
          channelOrHost: feed.name,
        }))
      : [],
  );
  const health = assessFeeds(outcomes);
  if (health.failed.length > 0) log.warn({ failed: health.failed }, 'Some feeds could not be read');

  log.info({ totalEntriesScanned: discovered.length }, 'RSS feeds successfully harvested');

  // 3. Match titles against known phone aliases
  interface EnqueueCandidate {
    readonly phoneId: string;
    readonly adapter: 'youtube' | 'article';
    readonly url: string;
    readonly title: string;
    readonly temporalCategory:
      | 'launch'
      | 'long_term_6m'
      | 'long_term_1y'
      | 'comparison'
      | 'general';
  }

  const candidates: EnqueueCandidate[] = [];
  for (const item of discovered) {
    const hits = matchAliases(item.title, aliases);
    if (hits.length === 0) continue;

    const temporalCategory = classifyTemporalCategory(item.title, hits.length);

    for (const hit of hits) {
      candidates.push({
        phoneId: hit.phoneId,
        adapter: item.platform,
        url: item.url,
        title: item.title,
        temporalCategory,
      });
    }
  }

  log.info({ matchedCandidates: candidates.length }, 'Phone aliases matched on RSS candidates');

  // 4. Batch pre-deduplication against `crawl_queue` AND `sources`
  let enqueuedCount = 0;
  if (candidates.length > 0) {
    const distinctUrls = [...new Set(candidates.map((c) => c.url))];

    // Check crawl_queue
    const existingQueue = await db
      .select({ url: crawlQueue.url, phoneId: crawlQueue.phoneId })
      .from(crawlQueue)
      .where(inArray(crawlQueue.url, distinctUrls));
    const seenInQueue = new Set(existingQueue.map((r) => `${r.phoneId}:${r.url}`));

    // Check sources
    const existingSources = await db
      .select({ url: sources.url, phoneId: sources.phoneId })
      .from(sources)
      .where(inArray(sources.url, distinctUrls));
    const seenInSources = new Set(existingSources.map((r) => `${r.phoneId}:${r.url}`));

    const rowsToInsert = candidates
      .filter(
        (c) =>
          !seenInQueue.has(`${c.phoneId}:${c.url}`) && !seenInSources.has(`${c.phoneId}:${c.url}`),
      )
      .slice(0, args.maxCandidates * 10)
      .map((c) => ({
        phoneId: c.phoneId,
        adapter: c.adapter,
        url: c.url,
        tier: 'hot' as const,
        status: 'queued' as const,
        temporalCategory: c.temporalCategory,
        scheduledFor: new Date(),
        attempts: 0,
      }));

    if (args.dryRun) {
      console.log(`[source-watch:dry-run] Would enqueue ${rowsToInsert.length} items:`);
      for (const row of rowsToInsert) {
        console.log(`  - [${row.temporalCategory}] ${row.adapter}: ${row.url}`);
      }
    } else if (rowsToInsert.length > 0) {
      await db.insert(crawlQueue).values(rowsToInsert);
      enqueuedCount = rowsToInsert.length;
      log.info({ enqueuedCount }, 'Successfully enqueued fresh sources into crawl_queue');
    }
  }

  // 5. Stage phones the channels talk about that the catalog does not have.
  let stagedNewCandidates = 0;
  try {
    stagedNewCandidates = await stageUncatalogedPhones(
      db,
      discovered
        .filter((item) => item.platform === 'youtube')
        .map((item) => ({
          url: item.url,
          videoId: item.videoId,
          title: item.title,
          publishedAt: item.publishedAt?.toISOString() ?? null,
          creator: item.channelOrHost,
        })),
      { dryRun: args.dryRun, log: (line) => console.log(line) },
    );
  } catch (scoutErr) {
    log.warn(
      { err: summarizeErrorChainForLogs(scoutErr) },
      'Autonomous scout encountered non-fatal error',
    );
  }

  // Only a channel that answered was polled, so that a broken one grows stale and is reported.
  const polled = outcomes.flatMap(({ feed, result }) =>
    result.ok && feed.channelId ? [feed.channelId] : [],
  );
  if (!args.dryRun && polled.length > 0) {
    await db
      .update(creatorProfiles)
      .set({ lastPolledAt: new Date() })
      .where(inArray(creatorProfiles.externalId, polled));
  }

  console.log(
    `[source-watch] done: ${discovered.length} items from ${outcomes.length - health.failed.length} of ` +
      `${outcomes.length} feeds. Enqueued: ${enqueuedCount}. New uncataloged phones staged: ${stagedNewCandidates}.`,
  );
  for (const line of health.failed) console.log(`[source-watch] feed failed: ${line}`);
  if (health.problems.length > 0) {
    console.error(`[source-watch] needs attention:\n  ${health.problems.join('\n  ')}`);
    process.exit(1);
  }
  process.exit(0);
}

if (process.argv[1]?.endsWith('source-watch.ts') || process.argv[1]?.includes('source-watch')) {
  main().catch((err) => {
    console.error('[source-watch] Fatal error:', err);
    process.exit(1);
  });
}
