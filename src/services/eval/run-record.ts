/**
 * Eval run records: the public, provenance-carrying summary of one measured eval run.
 *
 * Contents: `RunRecordInput` (zod schema), `buildRunRecord`, `writeRunRecord` (writes
 * `eval-runs/<runId>.json`, never overwrites) and `wilsonInterval` (95% interval for a proportion).
 *
 * Notes: Plan 35 WP-04 and WP-10. A record may only hold what a harness measured: counts, metric values
 * with 95% intervals, hashes, model IDs and call counts. It has no free-text fields, so no query text,
 * answer text or user data can reach this public folder; raw outputs belong in the private eval store.
 * A metric without an interval must say so (`ci95: null`) instead of leaving it out.
 * This module computes nothing about quality itself; callers pass in values they measured.
 *
 * Used by: eval harnesses (WP-10 onward), `scripts/check-metric-provenance.ts` (reads the files).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const finite = z.number().finite();

const metricSchema = z
  .object({
    value: finite,
    /** 95% interval, or null when it was not computed. */
    ci95: z.tuple([finite, finite]).nullable(),
  })
  .strict()
  .refine((m) => m.ci95 === null || (m.ci95[0] <= m.value && m.value <= m.ci95[1]), {
    message: 'ci95 must contain the value',
  });

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and dashes');
const hex = (min: number) => z.string().regex(new RegExp(`^[0-9a-f]{${min},64}$`));

export const runRecordInputSchema = z
  .object({
    /** What was run, for example `retrieval` or `judge-labels`. Becomes part of the run ID. */
    kind: slug,
    gitSha: hex(7),
    datasetHash: hex(12),
    /** Split name, for example `dev` or `test`. */
    split: slug,
    n: z.number().int().min(1),
    metrics: z.record(slug.or(z.string().regex(/^[A-Za-z0-9@._-]+$/)), metricSchema),
    /** Model IDs by role, for example `{ judge: '...', generator: '...' }`. */
    models: z.record(z.string().regex(/^[A-Za-z0-9._:/-]+$/), z.string()).optional(),
    promptHashes: z.record(z.string(), hex(12)).optional(),
    configHash: hex(12).optional(),
    /** LLM calls this run used, by pool, as counted by the call budget. */
    llmCalls: z.record(z.string(), z.number().int().min(0)).optional(),
    timestamp: z.string().datetime(),
  })
  .strict();

export type RunRecordInput = z.infer<typeof runRecordInputSchema>;
export type RunRecord = RunRecordInput & { runId: string };

/** `YYYY-MM-DD-<kind>-<first 6 of datasetHash>-<first 6 of gitSha>`, stable for the same inputs. */
export function makeRunId(
  input: Pick<RunRecordInput, 'kind' | 'datasetHash' | 'gitSha' | 'timestamp'>,
): string {
  const day = input.timestamp.slice(0, 10);
  return `${day}-${input.kind}-${input.datasetHash.slice(0, 6)}-${input.gitSha.slice(0, 6)}`;
}

export function buildRunRecord(input: RunRecordInput): RunRecord {
  const parsed = runRecordInputSchema.parse(input);
  return { runId: makeRunId(parsed), ...parsed };
}

/** Write `<dir>/<runId>.json`. Refuses to overwrite: a run is a fact, not a draft. */
export function writeRunRecord(evalRunsDir: string, input: RunRecordInput): RunRecord {
  const record = buildRunRecord(input);
  const file = path.join(evalRunsDir, `${record.runId}.json`);
  if (existsSync(file)) throw new Error(`Run record ${record.runId} already exists`);
  mkdirSync(evalRunsDir, { recursive: true });
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
  return record;
}

/** Wilson 95% interval for `successes` out of `n` (a proportion metric such as Recall@k). */
export function wilsonInterval(successes: number, n: number): [number, number] {
  if (
    !Number.isInteger(n) ||
    n < 1 ||
    !Number.isInteger(successes) ||
    successes < 0 ||
    successes > n
  )
    throw new Error('wilsonInterval needs whole numbers with 0 <= successes <= n and n >= 1');
  const z95 = 1.959963984540054;
  const p = successes / n;
  const denom = 1 + (z95 * z95) / n;
  const centre = (p + (z95 * z95) / (2 * n)) / denom;
  const half = (z95 * Math.sqrt((p * (1 - p)) / n + (z95 * z95) / (4 * n * n))) / denom;
  // Rounding can leave a bound a hair past `p` when p is 0 or 1; the record schema requires it inside.
  return [Math.max(0, Math.min(p, centre - half)), Math.min(1, Math.max(p, centre + half))];
}
