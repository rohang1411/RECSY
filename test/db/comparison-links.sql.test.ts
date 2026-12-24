/**
 * Database test for the excerpts a comparison source gives to its other phones.
 *
 * Contents: linking a stored source to a second phone, keeping that link when the source is rewritten, and not
 * restoring a source an operator removed.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases. No model is called.
 * Used by: `pnpm test:db`.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { IngestionWriter, type PreparedChunk } from '../../src/services/ingest/writer';
import { loadSettledUrls } from '../../src/services/ingest/settled';
import { createTestClient, isLocalDb } from './helpers';

const URL = 'https://reviews.example/acme-one-vs-acme-two';
const SLUGS = ['acme-link-one', 'acme-link-two', 'acme-link-three'] as const;
const vector = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

describe.skipIf(!isLocalDb())('Comparison links', () => {
  let sql: postgres.Sql;
  let writer: IngestionWriter;
  let ids: string[];

  const excerpt = (chunkIndex: number, text: string): PreparedChunk => ({
    raw: { chunkIndex, text, tokens: 10 },
    embedding: vector,
  });
  const write = (hash: string, texts: string[]) =>
    writer.writeSource({
      phoneId: ids[0]!,
      type: 'article',
      raw: {
        candidate: {
          url: URL,
          title: 'Acme One vs Acme Two',
          author: null,
          channel: null,
          language: 'en',
          publishedAt: null,
          raw: {},
        },
        body: texts.join(' '),
        contentHash: hash,
        raw: {},
      },
      preparedChunks: texts.map((t, i) => excerpt(i, t)),
      embeddingModel: 'test',
      adapterName: 'article',
      primaryPhoneSlug: SLUGS[0],
      aliases: aliases(),
    });
  const aliases = () => [
    { phoneId: ids[0]!, slug: SLUGS[0], alias: 'Acme One', priority: 1 },
    { phoneId: ids[1]!, slug: SLUGS[1], alias: 'Acme Two', priority: 1 },
    { phoneId: ids[2]!, slug: SLUGS[2], alias: 'Acme Three', priority: 1 },
  ];
  const link = (sourceId: string, phone: number) =>
    writer.linkSource({
      sourceId,
      primaryPhoneId: ids[0]!,
      phoneId: ids[phone]!,
      aliases: aliases(),
      adapterName: 'article',
      url: URL,
      title: 'Acme One vs Acme Two',
    });
  const activeExcerpts = async (phone: number) => {
    const rows = await sql<{ text: string }[]>`
      SELECT text FROM chunks WHERE phone_id = ${ids[phone]!} AND status = 'active' ORDER BY chunk_index`;
    return rows.map((r) => r.text);
  };
  const linkedPhones = async () => {
    const rows = await sql<{ phone_id: string }[]>`
      SELECT l.phone_id FROM source_phone_links l JOIN sources s ON s.id = l.source_id WHERE s.url = ${URL}`;
    return rows.map((r) => r.phone_id).sort();
  };

  const cleanUp = async () => {
    await sql`DELETE FROM ingest_runs WHERE source_url = ${URL}`;
    await sql`DELETE FROM phones WHERE slug IN ${sql([...SLUGS])}`;
  };

  beforeAll(async () => {
    sql = createTestClient({ max: 2 });
    writer = new IngestionWriter(drizzle(sql));
    await cleanUp();
    ids = [];
    for (const slug of SLUGS) {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO phones (slug, brand, model) VALUES (${slug}, 'Acme', ${slug}) RETURNING id`;
      ids.push(row!.id);
    }
  });

  afterAll(async () => {
    await cleanUp();
    await sql.end({ timeout: 5 });
  });

  it('gives a second phone only the excerpts that name it, and none to a phone never named', async () => {
    const { sourceId } = await write('hash-1', [
      'The Acme One has a bright screen.',
      'The Acme Two charges faster than the Acme One.',
    ]);

    expect(await link(sourceId, 1)).toBe(1);
    expect(await link(sourceId, 1)).toBe(1);
    expect(await link(sourceId, 2)).toBe(0);

    expect(await activeExcerpts(1)).toEqual(['The Acme Two charges faster than the Acme One.']);
    expect(await linkedPhones()).toEqual([ids[0], ids[1]].sort());
  });

  it('keeps the second phone when the review is edited, with the new wording', async () => {
    await write('hash-2', [
      'The Acme One has a bright screen.',
      'The Acme Two now lasts longer than the Acme One.',
    ]);

    expect(await activeExcerpts(1)).toEqual(['The Acme Two now lasts longer than the Acme One.']);
    expect(await linkedPhones()).toEqual([ids[0], ids[1]].sort());
  });

  it('drops the link once the review stops naming that phone', async () => {
    await write('hash-3', ['The Acme One has a bright screen.']);

    expect(await activeExcerpts(1)).toEqual([]);
    expect(await linkedPhones()).toEqual([ids[0]]);
  });

  it('does not restore a source that was removed', async () => {
    await sql`UPDATE sources SET status = 'removed' WHERE url = ${URL}`;

    const result = await write('hash-4', ['The Acme One is back.']);

    expect(result).toMatchObject({ skipped: true, reason: 'source-removed' });
    const [row] = await sql<{ status: string }[]>`SELECT status FROM sources WHERE url = ${URL}`;
    expect(row?.status).toBe('removed');
  });

  it('reads back from ingest_runs which URLs are settled', async () => {
    await writer.recordRejectedRun({
      adapterName: 'article',
      phoneId: ids[2]!,
      sourceUrl: URL,
      candidateTitle: 'x',
      stage: 'curator',
      rejectedReason: 'off topic',
    });

    expect(await loadSettledUrls(drizzle(sql), ids[2]!)).toContain(URL);
    expect(await loadSettledUrls(drizzle(sql), ids[1]!)).not.toContain(URL);
  });
});
