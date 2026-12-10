/**
 * Idempotent ingestion writer.
 *
 * Responsibilities:
 *   1. Upsert the `sources` row keyed by `(phone_id, url)`. If the existing
 *      row's `content_hash` matches the candidate's hash, this is a no-op
 *      and the writer returns `{ skipped: true }` — the caller should NOT
 *      re-embed or re-insert chunks.
 *   2. Otherwise, sync the source's chunks atomically by content hash (Plan 35
 *      WP-05): rows whose hash is unchanged keep their ID (and embedding when none
 *      is supplied), new hashes are inserted, and rows that disappeared are marked
 *      `retired` instead of being deleted.
 *   3. Append an `ingest_runs` row capturing per-source telemetry.
 *
 * All DB work for a single source happens in one transaction so a partial
 * failure leaves no half-written state.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';

import { chunks, ingestRuns, phones, sourcePhoneLinks, sources } from '@/services/db/schema';
import { logger } from '@/services/logger';

import type { getDb } from '../db/client';
import { matchAliases, type AliasRow } from './agents/alias-match';
import { CHUNK_EMBEDDING_VERSION } from './chunking';
import { classifyIngestError, computeRetryAfter } from './error-classify';
import { chunkContentHashes } from './hashing';
import type { IngestErrorCode, IngestStage, RawChunk, RawSource, SourceType } from './types';

export type Db = ReturnType<typeof getDb>;

/** Marker for "keep the stored embedding"; replaced during `syncChunks`. */
export const EMBEDDING_REUSE: number[] = [];

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Brings a source's chunk rows in line with `rows` by content hash (Plan 35 WP-05).
 * Returns the number of active chunk rows for the source afterwards.
 */
export async function syncChunks(
  tx: Tx,
  sourceId: string,
  rows: readonly (typeof chunks.$inferInsert)[],
): Promise<number> {
  const existing = await tx
    .select({ id: chunks.id, contentHash: chunks.contentHash, status: chunks.status })
    .from(chunks)
    .where(eq(chunks.sourceId, sourceId));
  const plan = planChunkSync(sourceId, existing, rows);

  for (const u of plan.update) {
    const { embedding, embeddingModel, ...rest } = u.row;
    await tx
      .update(chunks)
      .set({
        ...rest,
        ...(embedding === EMBEDDING_REUSE ? {} : { embedding, embeddingModel }),
        contentHash: u.contentHash,
        status: 'active',
        retiredAt: null,
      })
      .where(eq(chunks.id, u.id));
  }

  if (plan.retire.length > 0) {
    await tx
      .update(chunks)
      .set({ status: 'retired', retiredAt: new Date() })
      .where(inArray(chunks.id, [...plan.retire]));
  }

  if (plan.insert.length > 0) await tx.insert(chunks).values([...plan.insert]);

  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(chunks)
    .where(and(eq(chunks.sourceId, sourceId), eq(chunks.status, 'active')));
  return n;
}

export interface ChunkSyncPlan {
  /** New rows (with `contentHash` set). */
  readonly insert: readonly (typeof chunks.$inferInsert)[];
  /** Existing rows that stay (same ID), reactivated if they were retired. */
  readonly update: readonly {
    readonly id: string;
    readonly contentHash: string;
    readonly row: typeof chunks.$inferInsert;
  }[];
  /** IDs of active rows that are no longer produced. */
  readonly retire: readonly string[];
}

/** Pure decision step of {@link syncChunks}: compares existing rows to the new set by hash. */
export function planChunkSync(
  sourceId: string,
  existing: readonly {
    readonly id: string;
    readonly contentHash: string | null;
    readonly status: 'active' | 'retired';
  }[],
  rows: readonly (typeof chunks.$inferInsert)[],
): ChunkSyncPlan {
  const hashes = chunkContentHashes(
    sourceId,
    rows.map((r) => ({ phoneId: r.phoneId, rawExcerpt: r.rawExcerpt ?? r.text })),
  );
  const byHash = new Map(
    existing.filter((e) => e.contentHash !== null).map((e) => [e.contentHash as string, e]),
  );
  const insert: Array<typeof chunks.$inferInsert> = [];
  const update: Array<{ id: string; contentHash: string; row: typeof chunks.$inferInsert }> = [];
  const kept = new Set<string>();
  rows.forEach((row, i) => {
    const contentHash = hashes[i]!;
    const hit = byHash.get(contentHash);
    if (hit) {
      kept.add(hit.id);
      update.push({ id: hit.id, contentHash, row });
      return;
    }
    if (row.embedding === EMBEDDING_REUSE) {
      throw new Error('chunk has no embedding and no stored row with the same content hash');
    }
    insert.push({ ...row, contentHash, status: 'active' });
  });
  const retire = existing.filter((e) => e.status === 'active' && !kept.has(e.id)).map((e) => e.id);
  return { insert, update, retire };
}

export interface WriteSourceInput {
  readonly phoneId: string;
  readonly type: SourceType;
  readonly raw: RawSource;
  /** Aligned 1:1 with `raw` chunks emitted by the adapter. */
  readonly preparedChunks: readonly PreparedChunk[];
  readonly embeddingModel: string;
  readonly adapterName: string;
  /**
   * Optional Curator-provided enrichment. Persisted to `sources` alongside
   * the body so downstream code (UI, audits) can filter/sort by quality.
   */
  readonly enrichment?: SourceEnrichment;
  /** Freshness tier this run was part of; mirrored into `ingest_runs.tier`. */
  readonly tier?: 'hot' | 'warm' | 'cold' | null;
  /** Optional discovery strategy label recorded in `ingest_runs.discovery_strategy`. */
  readonly discoveryStrategy?: string | null;
  /**
   * Optional secondary phone links (from Disambiguator). The primary phone is
   * always `phoneId` above; these are additional phones that received real
   * screen time (e.g. comparison videos). Written to `source_phone_links`
   * in the same transaction.
   */
  readonly secondaryPhoneLinks?: readonly {
    readonly phoneId: string;
    readonly relevance?: number | null;
  }[];
  /** Relevance for the primary phone in source_phone_links. */
  readonly primaryRelevance?: number | null;
  /** Temporal category (launch, long_term_6m, long_term_1y, comparison, reliability, general). */
  readonly temporalCategory?:
    | 'launch'
    | 'long_term_6m'
    | 'long_term_1y'
    | 'comparison'
    | 'reliability'
    | 'general';
  /** Primary phone slug (used for comparison chunk contextualization). */
  readonly primaryPhoneSlug?: string;
  /** Phone aliases used for entity-constrained secondary chunk filtering. */
  readonly aliases?: readonly AliasRow[];
}

/** Curator-populated source-level metadata. All fields are optional. */
export interface SourceEnrichment {
  readonly relevance?: number;
  readonly quality?: number;
  readonly sentimentSummary?: 'positive' | 'mixed' | 'negative' | 'neutral';
  readonly aspectsCovered?: readonly string[];
  readonly viewCount?: number;
  readonly engagementScore?: number;
  readonly publishedPrecision?: 'day' | 'month' | 'year';
}

export interface PreparedChunk {
  readonly raw: RawChunk;
  /**
   * Embedding of `raw.text`. `null` means "reuse the stored embedding": allowed only when a row
   * with the same content hash already exists for this source (Plan 35 WP-05); otherwise the
   * write fails rather than storing a chunk without a vector.
   */
  readonly embedding: readonly number[] | null;
}

export interface WriteResult {
  readonly skipped: boolean;
  readonly sourceId: string;
  readonly chunkCount: number;
  readonly reason?: 'unchanged-content';
}

export class IngestionWriter {
  private readonly log = logger.child({ component: 'ingest.writer' });

  constructor(private readonly db: Db) {}

  async writeSource(input: WriteSourceInput): Promise<WriteResult> {
    const {
      phoneId,
      type,
      raw,
      preparedChunks,
      embeddingModel,
      adapterName,
      enrichment,
      tier,
      discoveryStrategy,
      secondaryPhoneLinks,
      primaryRelevance,
      temporalCategory,
      primaryPhoneSlug,
      aliases,
    } = input;
    const startedAt = new Date();
    const url = raw.candidate.url;

    try {
      return await this.db.transaction(async (tx) => {
        // 1. Look for an existing source by (phone_id, url).
        const existing = await tx
          .select({ id: sources.id, contentHash: sources.contentHash })
          .from(sources)
          .where(sql`${sources.phoneId} = ${phoneId} and ${sources.url} = ${url}`)
          .limit(1);

        const temporalCat =
          temporalCategory ??
          ((raw.candidate.raw as Record<string, unknown>)?.temporalCategory as
            | 'launch'
            | 'long_term_6m'
            | 'long_term_1y'
            | 'comparison'
            | 'reliability'
            | 'general'
            | undefined) ??
          'general';

        const sourceRow = {
          phoneId,
          type,
          url,
          title: raw.candidate.title,
          author: raw.candidate.author,
          channel: raw.candidate.channel,
          language: raw.candidate.language,
          publishedAt: raw.candidate.publishedAt ? new Date(raw.candidate.publishedAt) : null,
          lastFetchedAt: new Date(),
          contentHash: raw.contentHash,
          status: 'active' as const,
          temporalCategory: temporalCat,
          rawJson: raw.raw as Record<string, unknown>,
          // Curator-populated enrichment (all optional / nullable columns).
          relevance: enrichment?.relevance !== undefined ? String(enrichment.relevance) : null,
          quality: enrichment?.quality !== undefined ? String(enrichment.quality) : null,
          sentimentSummary: enrichment?.sentimentSummary ?? null,
          aspectsCovered: enrichment?.aspectsCovered ? [...enrichment.aspectsCovered] : [],
          viewCount: enrichment?.viewCount ?? null,
          engagementScore:
            enrichment?.engagementScore !== undefined ? String(enrichment.engagementScore) : null,
          publishedPrecision: enrichment?.publishedPrecision ?? null,
        };

        // 2. If hash matches → bump lastFetchedAt only and return early.
        const prior = existing[0];
        if (prior && prior.contentHash === raw.contentHash) {
          const finishedAt = new Date();
          await tx
            .update(sources)
            .set({ lastFetchedAt: finishedAt, updatedAt: finishedAt })
            .where(eq(sources.id, prior.id));

          await tx.insert(ingestRuns).values({
            adapter: adapterName,
            phoneId,
            sourceUrl: url,
            status: 'skipped',
            chunksCreated: 0,
            tier: tier ?? null,
            discoveryStrategy: discoveryStrategy ?? null,
            rejectedReason: 'unchanged-content',
            stage: 'write',
            errorCode: null,
            retryAfter: null,
            candidateTitle: raw.candidate.title,
            startedAt,
            finishedAt,
            durationMs: finishedAt.getTime() - startedAt.getTime(),
          });

          return {
            skipped: true,
            sourceId: prior.id,
            chunkCount: 0,
            reason: 'unchanged-content' as const,
          };
        }

        // 3. Upsert source row.
        const [upserted] = await tx
          .insert(sources)
          .values(sourceRow)
          .onConflictDoUpdate({
            target: [sources.phoneId, sources.url],
            set: {
              title: sql`excluded.title`,
              author: sql`excluded.author`,
              channel: sql`excluded.channel`,
              language: sql`excluded.language`,
              publishedAt: sql`excluded.published_at`,
              lastFetchedAt: sql`excluded.last_fetched_at`,
              contentHash: sql`excluded.content_hash`,
              status: sql`excluded.status`,
              rawJson: sql`excluded.raw_json`,
              relevance: sql`excluded.relevance`,
              quality: sql`excluded.quality`,
              sentimentSummary: sql`excluded.sentiment_summary`,
              aspectsCovered: sql`excluded.aspects_covered`,
              viewCount: sql`excluded.view_count`,
              engagementScore: sql`excluded.engagement_score`,
              publishedPrecision: sql`excluded.published_precision`,
              temporalCategory: sql`coalesce(excluded.temporal_category, sources.temporal_category)`,
              updatedAt: sql`now()`,
            },
          })
          .returning({ id: sources.id });

        if (!upserted) {
          throw new Error('source upsert returned no row');
        }
        const sourceId = upserted.id;

        // 4. Sync chunks for this source by content hash (never delete; retire instead).
        let totalChunksInserted = 0;
        if (preparedChunks.length > 0) {
          const chunksToInsert: Array<typeof chunks.$inferInsert> = preparedChunks.map((pc) => ({
            sourceId,
            phoneId,
            chunkIndex: pc.raw.chunkIndex,
            text: pc.raw.rawExcerpt ?? pc.raw.text,
            rawExcerpt: pc.raw.rawExcerpt ?? pc.raw.text,
            contextualPreamble: pc.raw.contextualPreamble ?? null,
            embeddingVersion: CHUNK_EMBEDDING_VERSION,
            startTs: pc.raw.startTs ?? null,
            endTs: pc.raw.endTs ?? null,
            anchor: pc.raw.anchor ?? null,
            tokens: pc.raw.tokens,
            embedding: pc.embedding ? [...pc.embedding] : EMBEDDING_REUSE,
            embeddingModel,
            metadata: (pc.raw.metadata ?? {}) as Record<string, unknown>,
          }));

          // Entity-Constrained Chunk Association for secondary phone links
          if (
            secondaryPhoneLinks &&
            secondaryPhoneLinks.length > 0 &&
            aliases &&
            aliases.length > 0
          ) {
            const primarySlug = primaryPhoneSlug ?? 'primary';
            for (const sec of secondaryPhoneLinks) {
              if (sec.relevance != null && Number(sec.relevance) < 0.5) continue;
              const secAliases = aliases.filter((a) => a.phoneId === sec.phoneId);
              if (secAliases.length === 0) continue;

              for (const pc of preparedChunks) {
                if (matchAliases(pc.raw.text, secAliases).length > 0) {
                  chunksToInsert.push({
                    sourceId,
                    phoneId: sec.phoneId,
                    chunkIndex: pc.raw.chunkIndex,
                    text: pc.raw.rawExcerpt ?? pc.raw.text,
                    rawExcerpt: pc.raw.rawExcerpt ?? pc.raw.text,
                    embeddingVersion: CHUNK_EMBEDDING_VERSION,
                    contextualPreamble: `[COMPARISON EXCERPT: Comparing ${primarySlug} vs Secondary Reference]`,
                    startTs: pc.raw.startTs ?? null,
                    endTs: pc.raw.endTs ?? null,
                    anchor: pc.raw.anchor ?? null,
                    tokens: pc.raw.tokens,
                    embedding: pc.embedding ? [...pc.embedding] : EMBEDDING_REUSE, // Reuses the precomputed vector; 0 extra LLM calls.
                    embeddingModel,
                    metadata: {
                      ...((pc.raw.metadata ?? {}) as Record<string, unknown>),
                      role: 'secondary',
                      comparisonPrimarySubject: primarySlug,
                    },
                  });
                }
              }
            }
          }

          totalChunksInserted = await syncChunks(tx, sourceId, chunksToInsert);
        } else {
          totalChunksInserted = await syncChunks(tx, sourceId, []);
        }

        // 5. Replace source_phone_links for this source atomically. One row
        // for the primary phone (role=primary) + one per secondary.
        const linkRows: Array<{
          sourceId: string;
          phoneId: string;
          role: 'primary' | 'secondary';
          relevance: string | null;
        }> = [
          {
            sourceId,
            phoneId,
            role: 'primary',
            relevance: primaryRelevance != null ? String(primaryRelevance) : null,
          },
        ];
        const seenLinkPhones = new Set([phoneId]);
        for (const link of secondaryPhoneLinks ?? []) {
          if (seenLinkPhones.has(link.phoneId)) continue;
          seenLinkPhones.add(link.phoneId);
          linkRows.push({
            sourceId,
            phoneId: link.phoneId,
            role: 'secondary',
            relevance: link.relevance != null ? String(link.relevance) : null,
          });
        }
        await tx.delete(sourcePhoneLinks).where(eq(sourcePhoneLinks.sourceId, sourceId));
        if (linkRows.length > 0) {
          await tx.insert(sourcePhoneLinks).values(linkRows);
        }

        // 6. Invalidate scorecard for primary and linked secondary phones
        const phonesToNudge = [phoneId, ...(secondaryPhoneLinks ?? []).map((s) => s.phoneId)];
        if (phonesToNudge.length > 0) {
          await tx
            .update(phones)
            .set({ nextScorecardAt: sql`now()`, updatedAt: sql`now()` })
            .where(inArray(phones.id, phonesToNudge));
        }

        const finishedAt = new Date();
        await tx.insert(ingestRuns).values({
          adapter: adapterName,
          phoneId,
          sourceUrl: url,
          status: 'success',
          chunksCreated: totalChunksInserted,
          tier: tier ?? null,
          discoveryStrategy: discoveryStrategy ?? null,
          stage: 'write',
          errorCode: null,
          retryAfter: null,
          candidateTitle: raw.candidate.title,
          startedAt,
          finishedAt,
          durationMs: finishedAt.getTime() - startedAt.getTime(),
        });

        return { skipped: false, sourceId, chunkCount: totalChunksInserted };
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.error({ url, err: message }, 'writer transaction failed');
      const errorCode = classifyIngestError(err);
      // Best-effort failure record (outside the failed transaction).
      try {
        await this.db.insert(ingestRuns).values({
          adapter: adapterName,
          phoneId,
          sourceUrl: url,
          status: 'failed',
          chunksCreated: 0,
          error: message.slice(0, 2_000),
          stage: 'write',
          errorCode,
          retryAfter: computeRetryAfter(errorCode),
          candidateTitle: raw.candidate.title,
          startedAt,
          finishedAt: new Date(),
          durationMs: Date.now() - startedAt.getTime(),
        });
      } catch {
        // ignore — DB likely unavailable
      }
      throw err;
    }
  }

  /**
   * Record a pipeline failure before the write transaction (curator, embed, …).
   */
  async recordFailedRun(input: {
    readonly adapterName: string;
    readonly phoneId: string;
    readonly sourceUrl: string;
    readonly candidateTitle?: string | null;
    readonly stage: IngestStage;
    readonly errorCode: IngestErrorCode;
    readonly error: string;
    readonly retryAfter?: Date | null;
    readonly tier?: 'hot' | 'warm' | 'cold' | null;
    readonly discoveryStrategy?: string | null;
  }): Promise<void> {
    const startedAt = new Date();
    try {
      await this.db.insert(ingestRuns).values({
        adapter: input.adapterName,
        phoneId: input.phoneId,
        sourceUrl: input.sourceUrl,
        status: 'failed',
        chunksCreated: 0,
        error: input.error.slice(0, 2_000),
        stage: input.stage,
        errorCode: input.errorCode,
        retryAfter: input.retryAfter ?? null,
        candidateTitle: input.candidateTitle ?? null,
        tier: input.tier ?? null,
        discoveryStrategy: input.discoveryStrategy ?? null,
        startedAt,
        finishedAt: new Date(),
        durationMs: 0,
      });
    } catch (dbErr) {
      const message = dbErr instanceof Error ? dbErr.message : String(dbErr);
      this.log.warn({ url: input.sourceUrl, err: message }, 'failed to record failed ingest run');
    }
  }

  /**
   * Record a run that was filtered out before any DB writes — e.g. the
   * CuratorAgent rejected the source as off-topic/low-quality. We still want
   * this in `ingest_runs` so audits show why a candidate was dropped.
   */
  async recordRejectedRun(input: {
    readonly adapterName: string;
    readonly phoneId: string;
    readonly sourceUrl: string;
    readonly candidateTitle?: string | null;
    readonly rejectedReason: string;
    readonly stage?: IngestStage;
    readonly errorCode?: IngestErrorCode;
    readonly retryAfter?: Date | null;
    readonly tier?: 'hot' | 'warm' | 'cold' | null;
    readonly discoveryStrategy?: string | null;
    readonly error?: string | null;
  }): Promise<void> {
    const startedAt = new Date();
    try {
      await this.db.insert(ingestRuns).values({
        adapter: input.adapterName,
        phoneId: input.phoneId,
        sourceUrl: input.sourceUrl,
        status: 'skipped',
        chunksCreated: 0,
        rejectedReason: input.rejectedReason,
        stage: input.stage ?? 'curator',
        errorCode: input.errorCode ?? null,
        retryAfter: input.retryAfter ?? null,
        candidateTitle: input.candidateTitle ?? null,
        tier: input.tier ?? null,
        discoveryStrategy: input.discoveryStrategy ?? null,
        error: input.error ? input.error.slice(0, 2_000) : null,
        startedAt,
        finishedAt: startedAt,
        durationMs: 0,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn({ url: input.sourceUrl, err: message }, 'failed to record rejected ingest run');
    }
  }
}
