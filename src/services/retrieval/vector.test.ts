/**
 * Tests for the vector retriever's iterative-scan option (Plan 35 WP-33), on a fake SQL client.
 *
 * Contents: default path issues one query; `strict_order` sets the pgvector setting inside a transaction first.
 * Used by: vitest.
 */
import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { logger } from '@/services/logger';
import { VectorSearch } from './vector';

function fakeSql() {
  const log: string[] = [];
  const tag = (strings: TemplateStringsArray) => {
    log.push(strings.join('?').replace(/\s+/g, ' ').trim());
    return Promise.resolve([]);
  };
  const sql = Object.assign(tag, {
    begin: async (fn: (tx: unknown) => Promise<unknown>) => {
      log.push('BEGIN');
      const out = await fn(tag);
      log.push('COMMIT');
      return out;
    },
  });
  return { sql: sql as unknown as postgres.Sql, log };
}

const request = {
  phoneId: 'p1',
  query: 'battery',
  k: 5,
  queryEmbedding: Array.from({ length: 768 }, () => 0.01),
};

describe('VectorSearch iterative scan', () => {
  it('runs one plain query by default', async () => {
    const { sql, log } = fakeSql();
    await new VectorSearch({ sql, log: logger }).search(request);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('ORDER BY c.embedding <=>');
  });

  it('sets hnsw.iterative_scan inside a transaction before the query for strict_order', async () => {
    const { sql, log } = fakeSql();
    await new VectorSearch({ sql, log: logger }, { iterativeScan: 'strict_order' }).search(request);
    expect(log[0]).toBe('BEGIN');
    expect(log[1]).toContain("set_config('hnsw.iterative_scan', 'strict_order', true)");
    expect(log[2]).toContain('ORDER BY c.embedding <=>');
    expect(log[3]).toBe('COMMIT');
  });

  it('leaves the server default when the mode is off', async () => {
    const { sql, log } = fakeSql();
    await new VectorSearch({ sql, log: logger }, { iterativeScan: 'off' }).search(request);
    expect(log).toHaveLength(1);
  });
});
