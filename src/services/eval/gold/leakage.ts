/**
 * Leakage check for the gold query set.
 *
 * Contents: `jaccard`, `checkLeakage` and `scanRepoTexts`.
 *
 * Notes: Plan 35 WP-10 acceptance: no normalized `test` query may appear in `dev`, in `src/` prompts or anywhere
 * in the public repository. "Appears" means the normalized query text is a substring of the normalized file
 * text, or (against `dev` only) a near duplicate by word-set overlap. Violations carry the query ID and a path
 * or dev ID, never the query text, so the report is safe to paste. Queries under three words are skipped (a
 * short phrase would match too much by chance; the query-set rules already drop them). The scan reads files from
 * the repository checkout and skips build output and dependencies.
 *
 * Used by: `scripts/eval-gold.ts` (leakage command) and WP-10 acceptance.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { MIN_WORDS, normalizeQuery, type GoldQuery } from './query-set';

export function jaccard(a: string, b: string): number {
  const sa = new Set(a.split(' ').filter(Boolean));
  const sb = new Set(b.split(' ').filter(Boolean));
  if (sa.size === 0 && sb.size === 0) return 1;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

export interface Leak {
  readonly queryId: string;
  readonly where: 'dev' | 'repo-file';
  /** Dev query ID or repo-relative file path. */
  readonly ref: string;
  readonly kind: 'exact' | 'near-duplicate' | 'substring';
}

export interface LeakageInput {
  readonly queries: readonly GoldQuery[];
  readonly repoTexts: readonly { readonly path: string; readonly text: string }[];
  /** Word-set overlap at or above this counts as a near duplicate of a dev query. */
  readonly nearDuplicate?: number;
}

export function checkLeakage(input: LeakageInput): Leak[] {
  const threshold = input.nearDuplicate ?? 0.8;
  const leaks: Leak[] = [];
  const dev = input.queries
    .filter((q) => q.split === 'dev')
    .map((q) => ({ id: q.id, norm: normalizeQuery(q.text) }));
  const files = input.repoTexts.map((f) => ({ path: f.path, norm: normalizeQuery(f.text) }));
  for (const q of input.queries.filter((x) => x.split === 'test')) {
    const norm = normalizeQuery(q.text);
    if (norm.split(' ').length < MIN_WORDS) continue;
    for (const d of dev) {
      if (d.norm === norm) leaks.push({ queryId: q.id, where: 'dev', ref: d.id, kind: 'exact' });
      else if (jaccard(norm, d.norm) >= threshold)
        leaks.push({ queryId: q.id, where: 'dev', ref: d.id, kind: 'near-duplicate' });
    }
    for (const f of files)
      if (f.norm.includes(norm))
        leaks.push({ queryId: q.id, where: 'repo-file', ref: f.path, kind: 'substring' });
  }
  return leaks;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'output',
  'coverage',
  'playwright-report',
]);
const TEXT_EXT = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.mdx',
  '.txt',
  '.sql',
  '.yml',
  '.yaml',
  '.csv',
  '.html',
]);

/** Reads text files of a checkout (up to 2 MB each), skipping dependencies and build output. */
export function scanRepoTexts(root: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const abs = path.join(dir, name);
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.size <= 2_000_000 && TEXT_EXT.has(path.extname(name).toLowerCase()))
        out.push({
          path: path.relative(root, abs).split(path.sep).join('/'),
          text: readFileSync(abs, 'utf8'),
        });
    }
  };
  walk(root);
  return out;
}
