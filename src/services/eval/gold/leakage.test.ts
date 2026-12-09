/**
 * Tests for the gold leakage check.
 *
 * Contents: overlap measure, dev duplicates, repo substring matches, short-query skip, folder scanning.
 *
 * Notes: invented queries and a temporary folder.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { checkLeakage, jaccard, scanRepoTexts } from './leakage';
import { queryId, type GoldQuery } from './query-set';

/** Builds a query forced into a given split so each case is explicit. */
const q = (text: string, split: 'dev' | 'test'): GoldQuery => ({
  id: queryId(text),
  text,
  task: 'qa',
  origin: 'authored',
  category: 'spec-lookup',
  segment: 'mid',
  answerability: 'answerable',
  phones: [],
  language: 'en',
  split,
});

describe('jaccard', () => {
  it('is 1 for the same words in any order and 0 for disjoint words', () => {
    expect(jaccard('a b c', 'c b a')).toBe(1);
    expect(jaccard('a b', 'c d')).toBe(0);
    expect(jaccard('a b c d', 'a b c e')).toBe(3 / 5);
  });
});

describe('checkLeakage', () => {
  const test1 = q('does the pixel nine have wireless charging', 'test');
  it('passes a clean set', () => {
    const dev = q('which phone has the longest battery life', 'dev');
    expect(
      checkLeakage({
        queries: [test1, dev],
        repoTexts: [{ path: 'a.md', text: 'unrelated text' }],
      }),
    ).toEqual([]);
  });
  it('flags a near duplicate in dev without printing text', () => {
    const dev = q('does the pixel nine have wireless charging support', 'dev');
    const leaks = checkLeakage({ queries: [test1, dev], repoTexts: [] });
    expect(leaks).toEqual([
      { queryId: test1.id, where: 'dev', ref: dev.id, kind: 'near-duplicate' },
    ]);
  });
  it('flags a test query that appears in a repo file, ignoring case and punctuation', () => {
    const leaks = checkLeakage({
      queries: [test1],
      repoTexts: [
        { path: 'src/prompt.ts', text: 'Example: "Does the Pixel Nine have wireless charging?"' },
      ],
    });
    expect(leaks).toEqual([
      { queryId: test1.id, where: 'repo-file', ref: 'src/prompt.ts', kind: 'substring' },
    ]);
  });
  it('does not flag dev queries that appear in the repo, and skips very short queries', () => {
    const devOnly = q('which phone has the longest battery life', 'dev');
    const short = q('best phone', 'test');
    expect(
      checkLeakage({
        queries: [devOnly, short],
        repoTexts: [{ path: 'x.md', text: 'which phone has the longest battery life; best phone' }],
      }),
    ).toEqual([]);
  });
});

describe('scanRepoTexts', () => {
  it('reads text files, skips dependencies and non-text files', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scan-'));
    try {
      mkdirSync(path.join(dir, 'src'));
      mkdirSync(path.join(dir, 'node_modules'));
      writeFileSync(path.join(dir, 'src', 'a.ts'), 'hello');
      writeFileSync(path.join(dir, 'node_modules', 'b.ts'), 'skip me');
      writeFileSync(path.join(dir, 'c.png'), 'binary');
      expect(scanRepoTexts(dir)).toEqual([{ path: 'src/a.ts', text: 'hello' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
