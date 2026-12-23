/**
 * Tests for eval run records.
 *
 * Contents: schema strictness, no-overwrite, run ID stability, compatibility with the metric
 * provenance checker, and Wilson interval reference values.
 *
 * Notes: the Wilson reference values (8 of 10 gives about 0.490 to 0.943; 0 of 10 gives 0 to about 0.278)
 * are the published textbook figures for that formula, not outputs copied from this code.
 *
 * Used by: `pnpm vitest run src/services/eval/run-record`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateRunRecord } from '../../../scripts/check-metric-provenance';
import {
  buildRunRecord,
  makeRunId,
  wilsonInterval,
  writeRunRecord,
  type RunRecordInput,
} from './run-record';

const base: RunRecordInput = {
  kind: 'retrieval',
  gitSha: 'abcdef1234567',
  datasetHash: '0123456789abcdef',
  split: 'dev',
  n: 10,
  metrics: { 'recall@8': { value: 0.8, ci95: [0.49, 0.94] } },
  models: { judge: 'example-judge:1' },
  promptHashes: { judge: 'aabbccddeeff0011' },
  llmCalls: { 'wp10-oneoff': 3 },
  timestamp: '2026-12-10T08:00:00.000Z',
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'run-record-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('run records', () => {
  it('builds a stable run ID from kind, date, dataset and commit', () => {
    expect(makeRunId(base)).toBe('2026-12-10-retrieval-012345-abcdef');
    expect(buildRunRecord(base).runId).toBe(makeRunId(base));
  });

  it('writes a file the metric provenance checker accepts', () => {
    const rec = writeRunRecord(path.join(dir, 'eval-runs'), base);
    expect(validateRunRecord(dir, rec.runId)).toBeNull();
    expect(
      JSON.parse(readFileSync(path.join(dir, 'eval-runs', `${rec.runId}.json`), 'utf8')).n,
    ).toBe(10);
  });

  it('never overwrites an existing run', () => {
    writeRunRecord(path.join(dir, 'eval-runs'), base);
    expect(() => writeRunRecord(path.join(dir, 'eval-runs'), base)).toThrow(/already exists/);
  });

  it('rejects free-text fields, so query or answer text cannot reach the public folder', () => {
    expect(() =>
      buildRunRecord({ ...base, notes: 'query: best phone under 500' } as never),
    ).toThrow();
  });

  it('rejects non-finite values, n below 1, and an interval that excludes the value', () => {
    expect(() => buildRunRecord({ ...base, n: 0 })).toThrow();
    expect(() =>
      buildRunRecord({ ...base, metrics: { x: { value: Number.NaN, ci95: null } } }),
    ).toThrow();
    expect(() =>
      buildRunRecord({ ...base, metrics: { x: { value: 0.9, ci95: [0.1, 0.2] } } }),
    ).toThrow(/contain the value/);
  });

  it('requires an explicit ci95, with null meaning not computed', () => {
    expect(() => buildRunRecord({ ...base, metrics: { x: { value: 0.5 } } } as never)).toThrow();
    expect(
      buildRunRecord({ ...base, metrics: { x: { value: 0.5, ci95: null } } }).metrics.x?.ci95,
    ).toBeNull();
  });
});

describe('wilsonInterval', () => {
  it('matches published reference values', () => {
    const [lo, hi] = wilsonInterval(8, 10);
    expect(lo).toBeCloseTo(0.49, 2);
    expect(hi).toBeCloseTo(0.943, 2);
    const [lo0, hi0] = wilsonInterval(0, 10);
    expect(lo0).toBe(0);
    expect(hi0).toBeCloseTo(0.278, 2);
  });

  it('never puts a bound past the proportion itself, so a record accepts it', () => {
    // 0 of 3 used to give a lower bound of 5.6e-17, which failed the record schema.
    for (let n = 1; n <= 200; n += 1) {
      expect(wilsonInterval(0, n)[0]).toBeLessThanOrEqual(0);
      expect(wilsonInterval(n, n)[1]).toBeGreaterThanOrEqual(1);
    }
  });

  it('rejects impossible counts', () => {
    expect(() => wilsonInterval(11, 10)).toThrow();
    expect(() => wilsonInterval(1, 0)).toThrow();
  });
});
