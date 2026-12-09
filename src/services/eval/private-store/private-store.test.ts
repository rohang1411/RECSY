/**
 * Tests for the private eval store and the eval call budget.
 *
 * Contents: layout and safety checks, immutable dataset versions, manifest verification, config
 * snapshots, and budget reserve, release, daily and monthly limits.
 *
 * Notes: uses a temporary folder and a real local git repo; no database, LLM or network.
 *
 * Used by: `pnpm vitest run src/services/eval/private-store`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CallBudget, EvalBudgetExceededError, ledgerPath } from './call-budget';
import {
  canonicalJson,
  commitStore,
  initStore,
  resolveStoreDir,
  snapshotConfig,
  verifyStore,
  writeDatasetVersion,
} from './store';

let base: string;
let repo: string;
let store: string;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'eval-store-'));
  repo = path.join(base, 'public-repo');
  store = initStore(path.join(base, 'private-eval'), repo);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const gitLog = (): string[] =>
  execFileSync('git', ['log', '--format=%s'], { cwd: store, encoding: 'utf8' }).trim().split('\n');

describe('store location and layout', () => {
  it('refuses a folder inside the repository', () => {
    expect(() => resolveStoreDir(path.join(repo, 'eval-data'), repo)).toThrow(
      /outside the repository/,
    );
    expect(() => resolveStoreDir(repo, repo)).toThrow(/outside the repository/);
  });

  it('refuses an empty path', () => {
    expect(() => resolveStoreDir('', repo)).toThrow(/EVAL_PRIVATE_DIR/);
  });

  it('creates a local git repo with no remote and an initial commit', () => {
    expect(gitLog()).toEqual(['chore: initialise private eval store']);
    expect(execFileSync('git', ['remote'], { cwd: store, encoding: 'utf8' }).trim()).toBe('');
  });

  it('is safe to run init twice', () => {
    initStore(store, repo);
    expect(gitLog()).toHaveLength(1);
  });
});

describe('dataset versions', () => {
  const files = [
    { path: 'queries.jsonl', content: '{"q":"a"}\n{"q":"b"}\n' },
    { path: 'labels/llm.jsonl', content: '{"id":1,"label":2}\n' },
  ];

  it('writes a manifest with hashes, metadata and a dataset hash, and verifies clean', () => {
    const m = writeDatasetVersion(store, {
      name: 'gold',
      version: 'v3-dev',
      files,
      metadata: { judgeModel: 'example-judge', promptHash: 'abc' },
    });
    expect(m.files.map((f) => f.path)).toEqual(['labels/llm.jsonl', 'queries.jsonl']);
    expect(m.metadata).toEqual({ judgeModel: 'example-judge', promptHash: 'abc' });
    expect(verifyStore(store)).toEqual([]);
  });

  it('gives the same dataset hash for the same files regardless of input order', () => {
    const a = writeDatasetVersion(store, { name: 'gold', version: 'a', files });
    const b = writeDatasetVersion(store, {
      name: 'gold',
      version: 'b',
      files: [...files].reverse(),
    });
    expect(a.datasetHash).toBe(b.datasetHash);
  });

  it('keeps versions immutable', () => {
    writeDatasetVersion(store, { name: 'gold', version: 'v1', files });
    expect(() => writeDatasetVersion(store, { name: 'gold', version: 'v1', files })).toThrow(
      /immutable/,
    );
  });

  it('rejects paths that escape the version folder and unsafe names', () => {
    expect(() =>
      writeDatasetVersion(store, {
        name: 'gold',
        version: 'v1',
        files: [{ path: '../evil.txt', content: 'x' }],
      }),
    ).toThrow(/escapes/);
    expect(() => writeDatasetVersion(store, { name: '../x', version: 'v1', files })).toThrow(
      /dataset name/,
    );
  });

  it('detects an edited, a deleted and an extra file', () => {
    writeDatasetVersion(store, { name: 'gold', version: 'v1', files });
    const folder = path.join(store, 'datasets', 'gold', 'v1');
    writeFileSync(path.join(folder, 'queries.jsonl'), 'tampered\n');
    writeFileSync(path.join(folder, 'extra.txt'), 'new');
    rmSync(path.join(folder, 'labels', 'llm.jsonl'));
    const problems = verifyStore(store)
      .map((p) => `${p.path}:${p.problem}`)
      .sort();
    expect(problems).toEqual([
      'extra.txt:unlisted-file',
      'labels/llm.jsonl:missing',
      'queries.jsonl:hash-mismatch',
    ]);
  });

  it('commits a version to the store history', () => {
    writeDatasetVersion(store, { name: 'gold', version: 'v1', files });
    expect(commitStore(store, 'data: gold v1')).toMatch(/^[0-9a-f]{40}$/);
    expect(commitStore(store, 'nothing')).toBeNull();
    expect(gitLog()[0]).toBe('data: gold v1');
  });
});

describe('config snapshots', () => {
  it('is content addressed and independent of key order', () => {
    const a = snapshotConfig(store, 'judge', {
      model: 'm',
      temperature: 0,
      nested: { b: 1, a: 2 },
    });
    const b = snapshotConfig(store, 'judge', {
      nested: { a: 2, b: 1 },
      temperature: 0,
      model: 'm',
    });
    expect(a).toEqual(b);
    expect(readFileSync(path.join(store, a.file), 'utf8')).toBe(
      canonicalJson({ model: 'm', temperature: 0, nested: { a: 2, b: 1 } }),
    );
    const c = snapshotConfig(store, 'judge', { model: 'other' });
    expect(c.hash).not.toBe(a.hash);
  });
});

describe('call budget', () => {
  const pools = {
    nightly: { cap: 10, window: 'month' as const },
    oneoff: { cap: 5, window: 'once' as const },
    daily: { cap: 100, window: 'month' as const, dailyCap: 3 },
  };
  const day1 = new Date('2026-12-10T10:00:00Z');
  const budget = (): CallBudget => new CallBudget(ledgerPath(store), pools);

  it('stops at the cap and records nothing for the refused request', () => {
    const b = budget();
    b.reserve('nightly', 8, day1);
    expect(() => b.reserve('nightly', 3, day1)).toThrow(EvalBudgetExceededError);
    expect(b.remaining('nightly', day1)).toBe(2);
    b.reserve('nightly', 2, day1);
    expect(b.remaining('nightly', day1)).toBe(0);
  });

  it('keeps counts across instances (persisted ledger)', () => {
    budget().reserve('nightly', 4, day1);
    expect(budget().used('nightly', day1)).toBe(4);
  });

  it('resets a monthly pool next month but never resets a one-off pool', () => {
    const next = new Date('2027-01-02T00:00:00Z');
    const b = budget();
    b.reserve('nightly', 10, day1);
    b.reserve('oneoff', 5, day1);
    expect(b.remaining('nightly', next)).toBe(10);
    expect(b.remaining('oneoff', next)).toBe(0);
  });

  it('applies the daily cap and lets the next day continue', () => {
    const b = budget();
    b.reserve('daily', 3, day1);
    expect(() => b.reserve('daily', 1, day1)).toThrow(EvalBudgetExceededError);
    expect(b.remaining('daily', new Date('2026-12-11T01:00:00Z'))).toBe(3);
  });

  it('release gives calls back', () => {
    const b = budget();
    b.reserve('nightly', 6, day1);
    b.release('nightly', 4, day1);
    expect(b.remaining('nightly', day1)).toBe(8);
  });

  it('rejects an unknown pool and non-positive counts', () => {
    expect(() => budget().reserve('nope', 1, day1)).toThrow(/Unknown/);
    expect(() => budget().reserve('nightly', 0, day1)).toThrow(/positive/);
  });
});
