/**
 * Tests for the salient-term OR query in `FtsSearch`.
 *
 * Contents: it is the fallback when the all-words query finds nothing, and runs first when the rewrite flag is on.
 *
 * Notes: Plan 35 WP-21. A fake tagged-template `sql` returns canned rows and records which query ran, by a marker
 * in the SQL text. No database is opened.
 *
 * Used by: `pnpm vitest run src/services/retrieval`.
 */
import type { Logger } from 'pino';
import type postgres from 'postgres';
import { describe, expect, it, vi } from 'vitest';

import { FtsSearch } from './fts';

const row = (id: string) => ({
  chunk_id: id,
  source_id: 's1',
  chunk_text: 'text',
  rank: 0.5,
  start_ts: null,
  anchor: null,
  metadata: null,
  src_url: 'https://x',
  src_title: 't',
  src_type: 'article',
  src_author: null,
  src_channel: null,
  src_published_at: null,
});

function makeSql(behaviour: { rewrite?: 'rows' | 'empty' | 'throw'; legacy?: 'rows' | 'empty' }) {
  const ran: string[] = [];
  const sql = vi.fn(async (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('FROM phones')) return [{ brand: 'Google', model: 'Pixel 9 Pro' }];
    if (text.includes('websearch_to_tsquery')) {
      ran.push('legacy');
      return behaviour.legacy === 'rows' ? [row('lg')] : [];
    }
    if (text.includes('to_tsquery(')) {
      ran.push('rewrite');
      if (behaviour.rewrite === 'throw') throw new Error('bad tsquery');
      return behaviour.rewrite === 'rows' ? [row('rw')] : [];
    }
    throw new Error('unexpected query');
  });
  return { sql: sql as unknown as postgres.Sql, ran };
}

const log = { debug: vi.fn(), warn: vi.fn() } as unknown as Logger;
const request = { phoneId: 'p1', query: 'how is the battery life of the Pixel 9 Pro', k: 5 };

describe('FtsSearch queries', () => {
  it('stops at the all-words query when it finds something', async () => {
    const { sql, ran } = makeSql({ legacy: 'rows' });
    const out = await new FtsSearch({ sql, log }).search(request);
    expect(ran).toEqual(['legacy']);
    expect(out[0]!.chunkId).toBe('lg');
    expect(out[0]!.keywordMatch).toBeUndefined();
  });

  it('asks for any salient word when no chunk has them all, and marks those hits', async () => {
    const { sql, ran } = makeSql({ legacy: 'empty', rewrite: 'rows' });
    const out = await new FtsSearch({ sql, log }).search(request);
    expect(ran).toEqual(['legacy', 'rewrite']);
    expect(out[0]!.chunkId).toBe('rw');
    expect(out[0]!.keywordMatch).toBe('any-word');
  });

  it('does not run the same OR query twice when the flag is on and nothing matches', async () => {
    const { sql, ran } = makeSql({ rewrite: 'empty', legacy: 'empty' });
    await expect(new FtsSearch({ sql, log, rewrite: true }).search(request)).resolves.toEqual([]);
    expect(ran).toEqual(['rewrite', 'legacy']);
  });

  it('returns the rewritten result first when the flag is on', async () => {
    const { sql, ran } = makeSql({ rewrite: 'rows', legacy: 'rows' });
    const out = await new FtsSearch({ sql, log, rewrite: true }).search(request);
    expect(ran).toEqual(['rewrite']);
    expect(out[0]!.chunkId).toBe('rw');
  });

  it('falls back to the all-words query when the rewrite finds nothing or fails', async () => {
    for (const rewrite of ['empty', 'throw'] as const) {
      const { sql, ran } = makeSql({ rewrite, legacy: 'rows' });
      const out = await new FtsSearch({ sql, log, rewrite: true }).search(request);
      expect(ran).toEqual(['rewrite', 'legacy']);
      expect(out[0]!.chunkId).toBe('lg');
    }
  });

  it('looks up the phone name once per phone', async () => {
    const { sql } = makeSql({ rewrite: 'rows' });
    const fts = new FtsSearch({ sql, log, rewrite: true });
    await fts.search(request);
    await fts.search(request);
    const phoneLookups = (sql as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) =>
      (c[0] as TemplateStringsArray).join('?').includes('FROM phones'),
    );
    expect(phoneLookups).toHaveLength(1);
  });
});
