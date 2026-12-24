/**
 * Full-text search retriever (Postgres tsvector).
 *
 * Responsibilities:
 *   - Convert a user query into a ranked set of chunks via
 *     `websearch_to_tsquery` against the `chunks.text_tsv` generated
 *     column (English config, GIN-indexed — see `drizzle/fts.sql`).
 *   - `websearch_to_tsquery` requires every word, so a natural-language
 *     question often matches nothing. The fallback then asks for any of the
 *     question's salient words (`fts-query.ts`).
 *
 * Non-responsibilities:
 *   - We do not fuse with other retrievers here. That's RRF's job.
 *   - We do not ask the planner to prefer the GIN index — the generated
 *     column + GIN means `websearch_to_tsquery` @@ `text_tsv` is
 *     index-backed by default.
 *
 * Query sanitisation:
 *   - `websearch_to_tsquery` is deliberately forgiving; it accepts "google
 *     pixel or samsung" and friendlier phrase syntax. We still strip
 *     control characters and cap length to 2 KB so we don't ship
 *     pathological inputs to Postgres.
 *
 * Used by: `factory.ts` (the hybrid retriever) and the retrieval evals.
 */
import type { Logger } from 'pino';
import type postgres from 'postgres';

import { ValidationError } from '@/lib/errors';

import { toRetrievedPublishedAt } from './dates';
import { buildFtsQuery } from './fts-query';
import { expandSearchQuery } from './synonyms';
import type { RetrievalRequest, RetrievedChunk, Retriever } from './types';

const MAX_QUERY_BYTES = 2048;

interface FtsSearchRow {
  readonly chunk_id: string;
  readonly source_id: string;
  readonly chunk_text: string;
  readonly rank: number;
  readonly start_ts: number | null;
  readonly anchor: string | null;
  readonly metadata?: Record<string, unknown> | null;
  readonly src_url: string;
  readonly src_title: string;
  readonly src_type: 'youtube' | 'reddit' | 'article';
  readonly src_author: string | null;
  readonly src_channel: string | null;
  readonly src_published_at: Date | string | null;
  readonly src_temporal_category?: string | null;
}

export interface FtsSearchDeps {
  readonly sql: postgres.Sql;
  readonly log: Logger;
  /**
   * Plan 35 WP-21: run the salient-term OR query first instead of only as the fallback (flag
   * `RETRIEVAL_FTS_REWRITE`). Off by default until the WP-11 harness shows it helps.
   */
  readonly rewrite?: boolean;
}

/** Weight of the synonym group relative to the main term group when ranking the rewritten query. */
const SYNONYM_RANK_WEIGHT = 0.3;

export class FtsSearch implements Retriever {
  readonly name = 'fts';
  private readonly phoneTokens = new Map<string, readonly string[]>();

  constructor(private readonly deps: FtsSearchDeps) {}

  private async tokensForPhone(phoneId: string): Promise<readonly string[]> {
    const cached = this.phoneTokens.get(phoneId);
    if (cached) return cached;
    const rows = await this.deps.sql<{ brand: string; model: string }[]>`
      SELECT brand, model FROM phones WHERE id = ${phoneId} LIMIT 1
    `;
    const tokens = rows
      .flatMap((r) => `${r.brand} ${r.model}`.toLowerCase().split(/[^a-z0-9]+/))
      .filter(Boolean);
    this.phoneTokens.set(phoneId, tokens);
    return tokens;
  }

  /** OR of salient terms; synonyms count at a lower weight. Empty when nothing matches. */
  private async searchSalientTerms(request: RetrievalRequest): Promise<readonly RetrievedChunk[]> {
    const { phoneId, query, k } = request;
    const built = buildFtsQuery(query, await this.tokensForPhone(phoneId));
    if (!built.main) return [];
    const { sql, log } = this.deps;
    const synonyms = built.synonyms;
    const rows = await sql<FtsSearchRow[]>`
      WITH q AS (
        SELECT to_tsquery('english', ${built.main}) AS main,
               CASE WHEN ${synonyms} = '' THEN NULL ELSE to_tsquery('english', ${synonyms}) END AS syn
      )
      SELECT c.id                 AS chunk_id,
             c.source_id          AS source_id,
             c.text               AS chunk_text,
             ts_rank_cd(v.vec, q.main)
               + ${SYNONYM_RANK_WEIGHT} * coalesce(ts_rank_cd(v.vec, q.syn), 0) AS rank,
             c.start_ts           AS start_ts,
             c.anchor             AS anchor,
             c.metadata           AS metadata,
             s.url                AS src_url,
             s.title              AS src_title,
             s.type               AS src_type,
             s.author             AS src_author,
             s.channel            AS src_channel,
             s.published_at       AS src_published_at,
             s.temporal_category  AS src_temporal_category
        FROM chunks c
        JOIN sources s ON s.id = c.source_id
        CROSS JOIN q
        CROSS JOIN LATERAL (
          SELECT c.text_tsv || setweight(to_tsvector('english', coalesce(s.title, '')), 'B') AS vec
        ) v
       WHERE c.phone_id = ${phoneId}
         AND s.status   = 'active'
         AND c.status   = 'active'
         AND c.text_tsv @@ (CASE WHEN q.syn IS NULL THEN q.main ELSE q.main || q.syn END)
       ORDER BY rank DESC
       LIMIT ${k}
    `;
    log.debug(
      {
        phoneId,
        k,
        rows: rows.length,
        terms: built.terms.length,
        mode: 'tsquery-or',
        retriever: this.name,
      },
      'FTS salient-term search complete',
    );
    return rows.map((r) => ({ ...rowToChunk(r), keywordMatch: 'any-word' as const }));
  }

  async search(request: RetrievalRequest): Promise<readonly RetrievedChunk[]> {
    const { phoneId, query, k } = request;

    let salientTried = false;
    if (this.deps.rewrite) {
      try {
        const rewritten = await this.searchSalientTerms(request);
        if (rewritten.length > 0) return rewritten;
        salientTried = true;
      } catch (err) {
        // A failed rewrite must not cost the answer: fall through to the all-words query.
        this.deps.log.warn(
          { phoneId, err: err instanceof Error ? err.message : String(err) },
          'FTS rewrite failed; using the all-words query',
        );
      }
    }

    const expanded = expandSearchQuery(query);
    const normalised = sanitiseQuery(expanded);
    if (!normalised) {
      throw new ValidationError('FtsSearch received an empty query after sanitisation', {
        phoneId,
      });
    }

    const { sql, log } = this.deps;

    // Tier 1: tsvector match via websearch_to_tsquery + ts_rank_cd.
    const tsvRows = await sql<FtsSearchRow[]>`
      WITH q AS (
        SELECT websearch_to_tsquery('english', ${normalised}) AS query
      )
      SELECT c.id                                            AS chunk_id,
             c.source_id                                     AS source_id,
             c.text                                          AS chunk_text,
             ts_rank_cd(c.text_tsv || setweight(to_tsvector('english', coalesce(s.title, '')), 'B'), q.query) AS rank,
             c.start_ts                                      AS start_ts,
             c.anchor                                        AS anchor,
             c.metadata                                      AS metadata,
             s.url                                           AS src_url,
             s.title                                         AS src_title,
             s.type                                          AS src_type,
             s.author                                        AS src_author,
             s.channel                                       AS src_channel,
             s.published_at                                  AS src_published_at,
             s.temporal_category                             AS src_temporal_category
        FROM chunks c
        JOIN sources s ON s.id = c.source_id,
             q
       WHERE c.phone_id = ${phoneId}
         AND s.status   = 'active'
         AND c.status   = 'active'
         AND c.text_tsv @@ q.query
       ORDER BY rank DESC
       LIMIT ${k}
    `;

    if (tsvRows.length > 0) {
      log.debug(
        { phoneId, k, rows: tsvRows.length, mode: 'tsvector', retriever: this.name },
        'FTS search complete',
      );
      return tsvRows.map(rowToChunk);
    }

    // Tier 2: the all-words query matched nothing, which is the usual outcome
    // for a full question. Ask for any of its salient words instead.
    if (salientTried) return [];
    return this.searchSalientTerms(request);
  }
}

function rowToChunk(r: FtsSearchRow): RetrievedChunk {
  return {
    chunkId: r.chunk_id,
    sourceId: r.source_id,
    text: r.chunk_text,
    score: Number(r.rank),
    startTs: r.start_ts,
    anchor: r.anchor,
    metadata: (r.metadata as Record<string, unknown>) ?? undefined,
    source: {
      id: r.source_id,
      url: r.src_url,
      title: r.src_title,
      type: r.src_type,
      author: r.src_author,
      channel: r.src_channel,
      publishedAt: toRetrievedPublishedAt(r.src_published_at),
      temporalCategory: r.src_temporal_category ?? null,
    },
  };
}

/**
 * Defensive query cleanup.
 *
 * - Strips control characters (C0 + DEL) that `websearch_to_tsquery`
 *   would pass through to `ts_tokenize`, sometimes producing weird
 *   whitespace-only queries.
 * - Clamps to 2 KB. Longer queries are almost always pathology
 *   (copy-pasted articles, etc.) and not meaningful retrieval signal.
 *
 * Exported for test use.
 */
export function sanitiseQuery(raw: string): string {
  const clean = raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  const bytes = Buffer.byteLength(clean, 'utf8');
  if (bytes > MAX_QUERY_BYTES) {
    // Slice by chars is imperfect for UTF-8 but good enough as a safety net.
    return clean.slice(0, MAX_QUERY_BYTES);
  }
  return clean;
}
