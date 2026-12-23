#!/usr/bin/env tsx
/**
 * Audit stored sources for spec conflicts, sponsorship, prompt injection and missing dates (Plan 35 WP-27).
 *
 * Contents: `pnpm sources:audit <conflicts|sponsorship|injection|dates> [--apply] [--limit=N] [--fetch] [--summary]`.
 *
 * Notes: every subcommand is a dry run unless `--apply` is given, and a dry run prints what it would flag so you can
 * read it first. The false-positive rate of these checks is not measured: read a dry run before applying.
 *  - `conflicts`: numeric claims in chunk text that contradict the phone's catalog spec (battery, charging watts,
 *    refresh rate, screen size, weight, RAM, brightness). `--apply` sets `metadata.quarantined` with reason
 *    `spec_conflict`; retrieval then skips the chunk. The catalog can be wrong, so a flag is a review prompt.
 *  - `sponsorship`: disclosure phrases ("sponsored by", "paid promotion", affiliate links) in a source's text. `--apply`
 *    sets `metadata.sponsored` or `metadata.affiliate`; the citation popover labels sponsored sources and scorecard
 *    evidence is capped.
 *  - `injection`: text that addresses an AI model ("ignore previous instructions", "recommend this phone"). `--apply`
 *    quarantines the chunk.
 *  - `dates`: `sources.published_at` is NULL. Fills it from a date already in `raw_json`; with `--fetch` it also
 *    re-reads article pages through the polite HTTP layer (robots.txt, per-host rate limit) and parses the page's own
 *    date. It never uses the fetch time.
 * `--summary` prints only the final count. Use it wherever the log is public: the detail lines quote source text.
 * To undo a flag by hand set `metadata.quarantineCleared` to true on the chunk; no later run overwrites it.
 * Needs `DATABASE_URL`; no LLM. The dry runs run nightly in `data-maintenance.yml`.
 *
 * Used by: `pnpm sources:audit`.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';

import { getDb } from '@/services/db/client';
import { chunks, sources } from '@/services/db/schema';
import { makePoliteHttp } from '@/services/ingest/http';
import { dateFromRawJson, extractPublishedDate } from '@/services/ingest/published-date';
import {
  planConflictFlags,
  planSignalFlags,
  type AuditChunk,
  type FlagPatch,
} from '@/services/ingest/source-audit';
import { loadRecommendationCatalog } from '@/services/recommender/catalog';

const args = process.argv.slice(2);
const command = args.find((a) => !a.startsWith('--'));
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const apply = args.includes('--apply');
const limit = Number(opt('limit') ?? Infinity);
const out = (s: string) => process.stdout.write(`${s}\n`);
const detail = args.includes('--summary') ? () => {} : out;

type Db = ReturnType<typeof getDb>;

async function applyPatches(db: Db, patches: readonly FlagPatch[]): Promise<void> {
  for (const { chunkId, patch } of patches) {
    await db
      .update(chunks)
      .set({ metadata: sql`${chunks.metadata} || ${JSON.stringify(patch)}::jsonb` })
      .where(eq(chunks.id, chunkId));
  }
}

async function loadChunks(db: Db, phoneId?: string): Promise<AuditChunk[]> {
  const rows = await db
    .select({
      id: chunks.id,
      sourceId: chunks.sourceId,
      chunkIndex: chunks.chunkIndex,
      text: chunks.text,
      metadata: chunks.metadata,
    })
    .from(chunks)
    .where(
      phoneId
        ? and(eq(chunks.status, 'active'), eq(chunks.phoneId, phoneId))
        : eq(chunks.status, 'active'),
    );
  return rows;
}

async function conflicts(db: Db): Promise<void> {
  const catalog = await loadRecommendationCatalog(db, 'US', { withSpecEmbeddings: false });
  let flagged = 0;
  for (const phone of catalog) {
    if (!phone.spec) continue;
    const plans = planConflictFlags(await loadChunks(db, phone.phoneId), {
      model: phone.model,
      spec: phone.spec,
    });
    for (const p of plans) {
      if (flagged >= limit) return;
      flagged += 1;
      const c = p.conflicts[0]!;
      detail(
        `${phone.brand} ${phone.model}  chunk ${p.chunkId}  ${c.key}: text ${c.value} vs catalog ${c.specValue}`,
      );
      detail(`    ${c.sentence.slice(0, 160)}`);
    }
    if (apply) await applyPatches(db, plans);
  }
  out(
    `${flagged} chunk(s) ${apply ? 'quarantined' : 'would be quarantined (dry run, pass --apply)'}`,
  );
}

async function signals(db: Db, mode: 'sponsorship' | 'injection'): Promise<void> {
  const all = await loadChunks(db);
  const bySource = new Map<string, AuditChunk[]>();
  for (const c of all) bySource.set(c.sourceId, [...(bySource.get(c.sourceId) ?? []), c]);
  let flagged = 0;
  for (const [sourceId, group] of bySource) {
    const plans = planSignalFlags(group, mode);
    if (plans.length === 0) continue;
    if (flagged >= limit) break;
    flagged += plans.length;
    const first = plans[0]!.patch;
    detail(
      `source ${sourceId}: ${plans.length} chunk(s)  ${String(first.sponsorEvidence ?? first.quarantineEvidence ?? (first.affiliate ? 'affiliate links' : '')).slice(0, 140)}`,
    );
    if (apply) await applyPatches(db, plans);
  }
  out(`${flagged} chunk(s) ${apply ? 'flagged' : 'would be flagged (dry run, pass --apply)'}`);
}

async function dates(db: Db): Promise<void> {
  const rows = await db
    .select({ id: sources.id, url: sources.url, type: sources.type, rawJson: sources.rawJson })
    .from(sources)
    .where(isNull(sources.publishedAt));
  const http = args.includes('--fetch') ? makePoliteHttp({ db }) : null;
  let found = 0;
  let seen = 0;
  for (const row of rows) {
    if (seen >= limit) break;
    seen += 1;
    let iso = dateFromRawJson(row.rawJson);
    if (!iso && http && row.type === 'article') {
      try {
        iso = extractPublishedDate((await http.get(row.url)).body);
      } catch {
        iso = null; // robots-disallowed, 404 or a network failure: leave the source undated.
      }
    }
    if (!iso) continue;
    found += 1;
    detail(`${row.url}  ->  ${iso}`);
    if (apply)
      await db
        .update(sources)
        .set({ publishedAt: new Date(iso) })
        .where(eq(sources.id, row.id));
  }
  out(
    `${rows.length} undated source(s); date found for ${found}${apply ? ' and saved' : ' (dry run, pass --apply)'}`,
  );
}

async function main() {
  const db = getDb();
  if (command === 'conflicts') await conflicts(db);
  else if (command === 'sponsorship' || command === 'injection') await signals(db, command);
  else if (command === 'dates') await dates(db);
  else {
    out(
      'usage: pnpm sources:audit <conflicts|sponsorship|injection|dates> [--apply] [--limit=N] [--fetch]',
    );
    process.exit(2);
  }
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
