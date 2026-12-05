/**
 * Metric provenance check (Plan 35 WP-04).
 *
 * Why: fabricated metrics were added to this repository twice (Plan 35 N-04).
 * Intent is not a control, so CI enforces two rules on lines a change ADDS:
 *
 *  1. Docs and UI copy (`*.md`, `*.tsx`): a line that states a measurement
 *     (a percentage, Recall@k, nDCG, MRR, precision, F1, accuracy, p50/p95/p99,
 *     or a millisecond figure) must carry `[run:<runId>]`, and `eval-runs/<runId>.json`
 *     must exist and be a valid run record. A reviewer-visible `<!-- not-a-metric -->`
 *     on the same or the previous line marks a false positive. A file whose first 5
 *     lines contain `<!-- not-a-metric:file -->` is skipped (plans, reports and
 *     specs that quote external numbers or estimates).
 *  2. Code (`*.ts`, `*.tsx`, `*.mjs`): fails on boolean hit generation from loop
 *     indices (`i % 50 < 44` style) and on numeric literals assigned to
 *     `primaryMetricValue` outside tests and fixtures.
 *
 * Only added lines are checked by default (`--base <ref>`), so existing history does
 * not block unrelated work. `--all` scans every tracked file and is for audits.
 *
 * Usage:
 *   tsx scripts/check-metric-provenance.ts [--base origin/master] [--all] [--root <dir>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Violation {
  readonly file: string;
  readonly line: number;
  readonly rule:
    | 'doc-metric-without-run'
    | 'invalid-run-record'
    | 'loop-index-hit'
    | 'metric-literal';
  readonly message: string;
  readonly text: string;
}

export interface AddedLine {
  readonly n: number;
  readonly text: string;
}

const RUN_REF = /\[run:([A-Za-z0-9][A-Za-z0-9._-]*)\]/g;
const NOT_A_METRIC = /<!--\s*not-a-metric\s*-->/;
const FILE_MARKER = /<!--\s*not-a-metric:file\b/;

/** Patterns that read as a measurement. Deliberately broad: markers handle false positives. */
const METRIC_PATTERNS: readonly RegExp[] = [
  /\d(?:[\d.,]*\d)?\s?%/,
  /\b(?:recall|ndcg|mrr|precision|f1)(?:@\d+)?[^\d\n]{0,12}\d/i,
  /\bp(?:50|90|95|99)\b[^\d\n]{0,30}\d/i,
  /\d\W{0,6}\bp(?:50|90|95|99)\b/i,
  /\d(?:[\d.,]*\d)?\s?ms\b/i,
  /\baccuracy[^\d\n]{0,12}\d/i,
];

const LOOP_INDEX_HIT = /\bi\s*%\s*\d+\s*</;
const METRIC_LITERAL = /\bprimaryMetricValue\s*:\s*-?\d/;

const RUN_RECORD_FIELDS = ['runId', 'gitSha', 'datasetHash', 'n', 'metrics', 'timestamp'] as const;

export function isDocOrUi(file: string): boolean {
  if (file.startsWith('eval-runs/')) return false;
  return file.endsWith('.md') || file.endsWith('.tsx');
}

export function isCode(file: string): boolean {
  return /\.(?:ts|tsx|mjs)$/.test(file) && !file.startsWith('eval-runs/');
}

function isTestOrFixture(file: string): boolean {
  return (
    /\.test\.(?:ts|tsx)$/.test(file) || file.includes('fixtures/') || file.includes('__fixtures__/')
  );
}

export function lineLooksLikeMetric(text: string): boolean {
  return METRIC_PATTERNS.some((p) => p.test(text));
}

/** Validates `eval-runs/<id>.json`. Returns an error message or null when valid. */
export function validateRunRecord(root: string, runId: string): string | null {
  const file = path.join(root, 'eval-runs', `${runId}.json`);
  if (!existsSync(file)) return `run record eval-runs/${runId}.json does not exist`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return `eval-runs/${runId}.json is not valid JSON`;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return `eval-runs/${runId}.json is not an object`;
  }
  const rec = parsed as Record<string, unknown>;
  const missing = RUN_RECORD_FIELDS.filter((k) => rec[k] === undefined || rec[k] === null);
  if (missing.length > 0) {
    return `eval-runs/${runId}.json is missing: ${missing.join(', ')}`;
  }
  if (rec.runId !== runId) {
    return `eval-runs/${runId}.json has runId "${String(rec.runId)}", expected "${runId}"`;
  }
  return null;
}

export function scanFile(
  root: string,
  file: string,
  lines: readonly AddedLine[],
  prevText: (n: number) => string | undefined,
  head: readonly string[],
): Violation[] {
  const out: Violation[] = [];

  if (isCode(file) && !file.endsWith('check-metric-provenance.ts')) {
    for (const l of lines) {
      if (LOOP_INDEX_HIT.test(l.text)) {
        out.push({
          file,
          line: l.n,
          rule: 'loop-index-hit',
          message:
            'Hit/miss generated from a loop index. Metrics must come from running the system.',
          text: l.text.trim(),
        });
      }
      if (!isTestOrFixture(file) && METRIC_LITERAL.test(l.text)) {
        out.push({
          file,
          line: l.n,
          rule: 'metric-literal',
          message: 'Numeric literal assigned to primaryMetricValue. Compute it from a run.',
          text: l.text.trim(),
        });
      }
    }
  }

  if (isDocOrUi(file)) {
    if (head.slice(0, 5).some((h) => FILE_MARKER.test(h))) return out;
    for (const l of lines) {
      if (!lineLooksLikeMetric(l.text)) continue;
      if (NOT_A_METRIC.test(l.text)) continue;
      const prev = prevText(l.n);
      if (prev !== undefined && NOT_A_METRIC.test(prev)) continue;

      const refs = [...l.text.matchAll(RUN_REF)].map((m) => m[1]!);
      if (refs.length === 0) {
        out.push({
          file,
          line: l.n,
          rule: 'doc-metric-without-run',
          message:
            'Looks like a measurement but has no [run:<runId>] reference. Add one, or mark <!-- not-a-metric -->.',
          text: l.text.trim(),
        });
        continue;
      }
      for (const id of refs) {
        const err = validateRunRecord(root, id);
        if (err) {
          out.push({
            file,
            line: l.n,
            rule: 'invalid-run-record',
            message: err,
            text: l.text.trim(),
          });
        }
      }
    }
  }
  return out;
}

/** Parses `git diff --unified=0` output into added lines per file. */
export function parseAddedLines(diff: string): Map<string, AddedLine[]> {
  const result = new Map<string, AddedLine[]>();
  let current: string | null = null;
  let n = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const target = raw.slice(4).trim();
      current = target === '/dev/null' ? null : target.replace(/^b\//, '');
      if (current && !result.has(current)) result.set(current, []);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      n = Number(hunk[1]);
      continue;
    }
    if (!current) continue;
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      result.get(current)!.push({ n, text: raw.slice(1) });
      n++;
    }
  }
  return result;
}

/** Normalizes a line so a moved line matches its original (whitespace, table padding, mojibake). */
export function normalizeForMove(text: string): string {
  const repaired = text.replace(/[\u00c2-\u00f4][\u0080-\u00bf\u0152-\u2122]+/g, (m) => {
    try {
      const bytes: number[] = [];
      for (const ch of m) {
        const code = ch.charCodeAt(0);
        bytes.push(code < 256 ? code : (CP1252[code] ?? -1));
      }
      if (bytes.includes(-1)) return m;
      return Buffer.from(bytes).toString('utf8');
    } catch {
      return m;
    }
  });
  return repaired
    .replace(/\]\([^)]*\)/g, ']()')
    .replace(/[\s|:-]+/g, ' ')
    .trim();
}

/** Windows-1252 code points above 0x7f that decode back to a single byte. */
const CP1252: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x0153: 0x9c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

/** Collects the normalized text of every line the diff removes (anywhere in the change). */
export function parseRemovedLines(diff: string): Set<string> {
  const removed = new Set<string>();
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('-') && !raw.startsWith('---')) {
      const text = normalizeForMove(raw.slice(1));
      if (text.length > 0) removed.add(text);
    }
  }
  return removed;
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
}

function resolveBase(root: string, base: string): string {
  for (const candidate of [base, 'HEAD~1']) {
    try {
      git(root, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]);
      if (candidate !== base) {
        console.warn(
          `[metric-provenance] base "${base}" not found; comparing against ${candidate}.`,
        );
      }
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  throw new Error(`Cannot resolve base "${base}" or HEAD~1. Fetch more history (fetch-depth: 0).`);
}

export function checkChanges(root: string, requestedBase: string): Violation[] {
  const base = resolveBase(root, requestedBase);
  const diff = git(root, ['diff', '--unified=0', '--no-color', '--no-ext-diff', `${base}...HEAD`]);
  const added = parseAddedLines(diff);
  // A line that this change only moves (removed in one place, added unchanged in another) is not a
  // new claim. Splitting a document must not re-flag every figure it already contained.
  const removed = parseRemovedLines(diff);
  for (const [file, ls] of added) {
    added.set(
      file,
      ls.filter((l) => !removed.has(normalizeForMove(l.text))),
    );
  }
  // Include uncommitted work so the check also helps locally.
  const local = parseAddedLines(
    git(root, ['diff', '--unified=0', '--no-color', '--no-ext-diff', 'HEAD']),
  );
  for (const [file, ls] of local) added.set(file, [...(added.get(file) ?? []), ...ls]);
  return scanAdded(root, added);
}

function scanAdded(root: string, added: Map<string, AddedLine[]>): Violation[] {
  const out: Violation[] = [];
  for (const [file, lines] of added) {
    if (!isCode(file) && !isDocOrUi(file)) continue;
    const abs = path.join(root, file);
    const full = existsSync(abs) ? readFileSync(abs, 'utf8').split('\n') : [];
    out.push(...scanFile(root, file, lines, (n) => full[n - 2], full));
  }
  return out;
}

export function checkAll(root: string): Violation[] {
  const files = git(root, ['ls-files']).split('\n').filter(Boolean);
  const added = new Map<string, AddedLine[]>();
  for (const file of files) {
    if (!isCode(file) && !isDocOrUi(file)) continue;
    const abs = path.join(root, file);
    if (!existsSync(abs)) continue;
    added.set(
      file,
      readFileSync(abs, 'utf8')
        .split('\n')
        .map((text, i) => ({ n: i + 1, text })),
    );
  }
  return scanAdded(root, added);
}

function main(): void {
  const argv = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = path.resolve(arg('--root') ?? process.cwd());
  const all = argv.includes('--all');
  const base = arg('--base') ?? 'origin/master';

  const violations = all ? checkAll(root) : checkChanges(root, base);
  if (violations.length === 0) {
    console.log(
      `[metric-provenance] PASS (${all ? 'all tracked files' : `lines added since ${base}`}).`,
    );
    return;
  }
  console.error(`[metric-provenance] FAIL: ${violations.length} problem(s).`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.message}\n    > ${v.text.slice(0, 160)}`);
  }
  console.error(
    '\nRule: never write a metric you did not produce by running a command. Cite the run as [run:<runId>] (eval-runs/<runId>.json), or write "not measured".',
  );
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
