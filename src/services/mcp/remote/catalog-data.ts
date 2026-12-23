/**
 * Catalog reads behind the remote MCP tools (Plan 35 WP-41).
 *
 * Contents: `resolvePhone`, `loadScorecards` (aspects with cited quotes) and `loadPhoneFacts` (spec and price).
 *
 * Notes: active phones only. A scorecard quote cites its passage and the source's URL; when a later re-ingest has
 * replaced the passage, the excerpt and stored title are returned without a URL.
 *
 * Used by: `tools.ts`.
 */
import { and, eq, inArray } from 'drizzle-orm';

import { buildCitationUrl } from '@/services/chat/citations';
import type { AppQueryDb } from '@/services/db/client';
import {
  aspectDefinitions,
  aspects,
  chunks,
  phoneRegionalDetails,
  phones,
  sources,
} from '@/services/db/schema';
import { findPhoneByName } from '@/services/recommender/why-not';
import type { RetrievedChunk } from '@/services/retrieval/types';

export interface McpPhoneRef {
  readonly id: string;
  readonly slug: string;
  readonly brand: string;
  readonly model: string;
}

export interface McpCitation {
  readonly chunkId: string;
  readonly excerpt: string;
  readonly title?: string;
  readonly url?: string;
  readonly publishedAt?: string;
}

export interface McpAspectScore {
  readonly aspect: string;
  readonly score: number;
  readonly confidence: number;
  readonly supporting: number;
  readonly dissenting: number;
  readonly summary: string;
  readonly supportingCitations: readonly McpCitation[];
  readonly dissentingCitations: readonly McpCitation[];
}

const QUOTES_PER_SIDE = 2;

/** A phone by slug or name. Ambiguous or unknown text returns the names to choose from. */
export async function resolvePhone(
  db: AppQueryDb,
  text: string,
): Promise<{ phone: McpPhoneRef } | { candidates: string[] }> {
  const catalog = await db
    .select({ id: phones.id, slug: phones.slug, brand: phones.brand, model: phones.model })
    .from(phones)
    .where(eq(phones.status, 'active'));
  const bySlug = catalog.find((phone) => phone.slug === text.trim().toLowerCase());
  return bySlug ? { phone: bySlug } : findPhoneByName(catalog, text);
}

interface StoredQuote {
  readonly chunkId?: unknown;
  readonly excerpt?: unknown;
  readonly sourceTitle?: unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function storedQuotes(raw: unknown): { chunkId: string; excerpt: string; title?: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { chunkId: string; excerpt: string; title?: string }[] = [];
  for (const item of raw as StoredQuote[]) {
    if (out.length === QUOTES_PER_SIDE) break;
    if (typeof item?.chunkId !== 'string' || typeof item.excerpt !== 'string') continue;
    out.push({
      chunkId: item.chunkId,
      excerpt: item.excerpt,
      ...(typeof item.sourceTitle === 'string' ? { title: item.sourceTitle } : {}),
    });
  }
  return out;
}

async function loadSources(db: AppQueryDb, chunkIds: readonly string[]) {
  const ids = [...new Set(chunkIds.filter((id) => UUID.test(id)))];
  if (ids.length === 0) return new Map<string, Omit<McpCitation, 'chunkId' | 'excerpt'>>();
  const rows = await db
    .select({
      id: chunks.id,
      startTs: chunks.startTs,
      anchor: chunks.anchor,
      url: sources.url,
      title: sources.title,
      type: sources.type,
      publishedAt: sources.publishedAt,
    })
    .from(chunks)
    .innerJoin(sources, eq(sources.id, chunks.sourceId))
    .where(inArray(chunks.id, ids));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        title: row.title,
        url: buildCitationUrl({
          startTs: row.startTs,
          anchor: row.anchor,
          source: { url: row.url, type: row.type },
        } as RetrievedChunk),
        ...(row.publishedAt ? { publishedAt: row.publishedAt.toISOString() } : {}),
      },
    ]),
  );
}

/** Scorecards per phone id, newest definition version of each aspect, quotes resolved to their sources. */
export async function loadScorecards(
  db: AppQueryDb,
  phoneIds: readonly string[],
): Promise<Map<string, McpAspectScore[]>> {
  if (phoneIds.length === 0) return new Map();
  const rows = await db
    .select({
      phoneId: aspects.phoneId,
      aspect: aspectDefinitions.aspect,
      version: aspectDefinitions.version,
      score: aspects.score,
      confidence: aspects.confidence,
      supporting: aspects.nSupporting,
      dissenting: aspects.nDissenting,
      summary: aspects.summary,
      supportingQuotes: aspects.supportingQuotes,
      dissentingQuotes: aspects.dissentingQuotes,
    })
    .from(aspects)
    .innerJoin(aspectDefinitions, eq(aspectDefinitions.id, aspects.aspectDefinitionId))
    .where(inArray(aspects.phoneId, [...phoneIds]));

  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.phoneId}:${row.aspect}`;
    const seen = latest.get(key);
    if (!seen || row.version > seen.version) latest.set(key, row);
  }

  const quoted = [...latest.values()].map((row) => ({
    row,
    supporting: storedQuotes(row.supportingQuotes),
    dissenting: storedQuotes(row.dissentingQuotes),
  }));
  const found = await loadSources(
    db,
    quoted.flatMap((q) => [...q.supporting, ...q.dissenting].map((quote) => quote.chunkId)),
  );
  const cite = (quote: { chunkId: string; excerpt: string; title?: string }): McpCitation => ({
    ...quote,
    ...found.get(quote.chunkId),
  });

  const out = new Map<string, McpAspectScore[]>();
  for (const { row, supporting, dissenting } of quoted) {
    const list = out.get(row.phoneId) ?? [];
    list.push({
      aspect: row.aspect,
      score: Number(row.score),
      confidence: Number(row.confidence),
      supporting: row.supporting,
      dissenting: row.dissenting,
      summary: row.summary,
      supportingCitations: supporting.map(cite),
      dissentingCitations: dissenting.map(cite),
    });
    out.set(row.phoneId, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.aspect.localeCompare(b.aspect));
  return out;
}

export interface McpPhoneFacts extends McpPhoneRef {
  readonly msrpUsd: string | null;
  readonly localPrice: string | null;
  readonly localCurrency: string | null;
  readonly priceIsEstimated: boolean | null;
  readonly spec: unknown;
}

export async function loadPhoneFacts(
  db: AppQueryDb,
  phoneIds: readonly string[],
  regionCode: string,
): Promise<McpPhoneFacts[]> {
  const rows = await db
    .select({
      id: phones.id,
      slug: phones.slug,
      brand: phones.brand,
      model: phones.model,
      msrpUsd: phones.msrpUsd,
      spec: phones.specJson,
      localPrice: phoneRegionalDetails.price,
      localCurrency: phoneRegionalDetails.currency,
      priceIsEstimated: phoneRegionalDetails.isEstimated,
    })
    .from(phones)
    .leftJoin(
      phoneRegionalDetails,
      and(
        eq(phoneRegionalDetails.phoneId, phones.id),
        eq(phoneRegionalDetails.countryCode, regionCode),
      ),
    )
    .where(inArray(phones.id, [...phoneIds]));
  // Keep the order the caller asked for.
  return phoneIds.flatMap((id) => rows.filter((row) => row.id === id).slice(0, 1));
}
