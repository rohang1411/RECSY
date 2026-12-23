/**
 * The catalog reads behind the remote MCP tools, on real PostgreSQL (Plan 35 WP-41).
 *
 * Contents: phone lookup, scorecards with quotes resolved to their sources, and regional facts.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AppDb } from '@/services/db/client';
import * as schema from '@/services/db/schema';
import { loadPhoneFacts, loadScorecards, resolvePhone } from '@/services/mcp/remote/catalog-data';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('MCP catalog reads', () => {
  let sql: postgres.Sql;
  let db: AppDb;
  let phoneId: string;
  let definitionId: string;
  let chunkId: string;
  const tag = randomUUID().slice(0, 8);
  const gone = randomUUID();

  beforeAll(async () => {
    sql = createTestClient({ max: 4 });
    db = drizzle(sql, { schema }) as unknown as AppDb;
    const [phone] = await sql<{ id: string }[]>`
      INSERT INTO phones (slug, brand, model, msrp_usd)
      VALUES (${`mcp-${tag}`}, 'Mcp', ${`One ${tag}`}, '500') RETURNING id
    `;
    phoneId = phone!.id;
    const [source] = await sql<{ id: string }[]>`
      INSERT INTO sources (phone_id, type, url, title, content_hash, published_at)
      VALUES (${phoneId}, 'youtube', 'https://youtube.com/watch?v=abc', 'Review', ${tag},
              '2026-01-02T00:00:00Z')
      RETURNING id
    `;
    const embedding = `[${Array.from({ length: 768 }, () => 0).join(',')}]`;
    const [chunk] = await sql<{ id: string }[]>`
      INSERT INTO chunks (source_id, phone_id, chunk_index, text, tokens, embedding, start_ts)
      VALUES (${source!.id}, ${phoneId}, 0, 'sharp photos', 2, ${embedding}::vector, 90)
      RETURNING id
    `;
    chunkId = chunk!.id;
    const [definition] = await sql<{ id: string }[]>`
      INSERT INTO aspect_definitions (aspect, version, description)
      VALUES ('camera', ${1_000 + Math.floor(Math.random() * 1_000_000)}, 'test') RETURNING id
    `;
    definitionId = definition!.id;
    const quotes = JSON.stringify([
      { chunkId, excerpt: 'sharp photos' },
      { chunkId: gone, excerpt: 'from an earlier ingest', sourceTitle: 'Old review' },
    ]);
    await sql`
      INSERT INTO aspects
        (phone_id, aspect_definition_id, score, raw_score, confidence, n_supporting, supporting_quotes)
      VALUES (${phoneId}, ${definitionId}, 8.5, 8.5, 0.6, 2, ${quotes}::text::jsonb)
    `;
  });

  afterAll(async () => {
    await sql`DELETE FROM phones WHERE id = ${phoneId}`;
    await sql`DELETE FROM aspect_definitions WHERE id = ${definitionId}`;
    await sql.end({ timeout: 5 });
  });

  it('finds a phone by slug or by name', async () => {
    for (const text of [`mcp-${tag}`, `Mcp One ${tag}`]) {
      await expect(resolvePhone(db, text)).resolves.toMatchObject({ phone: { id: phoneId } });
    }
    await expect(resolvePhone(db, `nothing ${tag}`)).resolves.toEqual({ candidates: [] });
  });

  it('cites each quote, and keeps a quote whose passage is gone', async () => {
    const cards = await loadScorecards(db, [phoneId]);
    const [camera] = cards.get(phoneId)!;

    expect(camera).toMatchObject({ aspect: 'camera', score: 8.5, supporting: 2 });
    expect(camera!.supportingCitations).toEqual([
      {
        chunkId,
        excerpt: 'sharp photos',
        title: 'Review',
        url: 'https://youtube.com/watch?v=abc&t=90',
        publishedAt: '2026-01-02T00:00:00.000Z',
      },
      { chunkId: gone, excerpt: 'from an earlier ingest', title: 'Old review' },
    ]);
  });

  it('returns facts for the region asked', async () => {
    await expect(loadPhoneFacts(db, [phoneId], 'IN')).resolves.toMatchObject([
      { slug: `mcp-${tag}`, msrpUsd: expect.stringContaining('500'), localPrice: null },
    ]);
  });
});
