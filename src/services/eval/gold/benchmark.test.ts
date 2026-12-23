/**
 * What the public benchmark export may and may not contain (Plan 35 WP-42).
 *
 * Used by: `pnpm test`.
 */
import { describe, expect, it } from 'vitest';

import { buildPublicBenchmark, benchmarkReadme, type BenchmarkSource } from './benchmark';
import type { Qrel } from './dataset';
import type { PoolEntry } from './pooling';
import type { GoldQuery } from './query-set';

const query = (id: string, split: 'dev' | 'test', origin: 'authored' | 'log'): GoldQuery => ({
  id,
  text: `question ${id} about the battery`,
  task: 'qa',
  origin,
  category: 'other',
  segment: 'any',
  answerability: 'answerable',
  phones: ['pixel-9'],
  language: 'en',
  split,
});

const entry = (queryId: string, key: string, sourceId: string, text: string): PoolEntry => ({
  queryId,
  phoneSlug: 'pixel-9',
  key,
  sourceId,
  text,
  ranks: {},
  origin: 'retrieved',
});

const qrel = (queryId: string, key: string): Qrel => ({
  queryId,
  key,
  grade: 2,
  source: 'human',
});

const sources = new Map<string, BenchmarkSource>([
  ['yt', { url: 'https://youtube.com/watch?v=a', type: 'youtube' }],
  ['rd', { url: 'https://reddit.com/r/x/1', type: 'reddit' }],
]);

const built = buildPublicBenchmark({
  queries: [
    query('dev1', 'dev', 'authored'),
    query('test1', 'test', 'authored'),
    query('log1', 'dev', 'log'),
  ],
  pool: [
    entry('dev1', 'yt:1', 'yt', 'one two three four five mail me at a@b.co'),
    entry('dev1', 'rd:1', 'rd', 'a redditor said something'),
    entry('dev1', 'gone:1', 'gone', 'no source for this'),
    entry('test1', 'yt:secret', 'yt', 'private test passage'),
    entry('log1', 'yt:log', 'yt', 'logged question passage'),
  ],
  qrels: [
    qrel('dev1', 'yt:1'),
    qrel('dev1', 'rd:1'),
    qrel('dev1', 'gone:1'),
    qrel('test1', 'yt:secret'),
    qrel('log1', 'yt:log'),
  ],
  sources,
  excerptWords: 3,
});

describe('buildPublicBenchmark', () => {
  it('publishes only dev questions written for the benchmark', () => {
    expect(built.queries.map((q) => q.id)).toEqual(['dev1']);
    expect(built.queries[0]).not.toHaveProperty('split');
    const everything = JSON.stringify(built);
    expect(everything).not.toContain('test1');
    expect(everything).not.toContain('private test passage');
    expect(everything).not.toContain('logged question passage');
    expect(built.withheld).toEqual({
      testQueries: 1,
      loggedQueries: 1,
      unattributablePassages: 1,
    });
  });

  it('cuts excerpts short, gives Reddit a link only and drops what cannot be attributed', () => {
    expect(built.passages).toEqual([
      { key: 'rd:1', url: 'https://reddit.com/r/x/1', sourceType: 'reddit' },
      {
        key: 'yt:1',
        url: 'https://youtube.com/watch?v=a',
        sourceType: 'youtube',
        excerpt: 'one two three …',
      },
    ]);
    expect(built.qrels.map((q) => q.key)).toEqual(['yt:1', 'rd:1']);
  });

  it('removes contact details from excerpts', () => {
    const full = buildPublicBenchmark({
      queries: [query('dev1', 'dev', 'authored')],
      pool: [entry('dev1', 'yt:1', 'yt', 'write to a@b.co or @someone for more')],
      qrels: [],
      sources,
    });
    expect(full.passages[0]!.excerpt).toBe('write to [email] or [handle] for more');
  });

  it('states the counts and that no licence is chosen', () => {
    const readme = benchmarkReadme(built);
    expect(readme).toContain('1 questions');
    expect(readme).toContain('No\nlicence has been chosen');
  });
});
