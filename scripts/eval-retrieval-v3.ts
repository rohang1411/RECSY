#!/usr/bin/env tsx
/**
 * Retrieval harness on the gold dataset v3 (Plan 35 WP-11).
 *
 * Contents: `run` and `compare`. Run `pnpm eval:retrieval:v3` with no arguments for usage.
 *
 * Notes: runs the real vector, FTS and hybrid retrievers against the graded qrels in the private store dataset
 * `gold-v3` and reports Recall@5/8/20, nDCG@5/8, MRR, judged@k (how much of each top list has a label), the
 * share of searches that returned anything (the FTS hit rate for the `fts` system) and each system's unique
 * relevant finds. Per-unit scores go to `$EVAL_PRIVATE_DIR/work/wp11/runs/<name>.json` so `compare` can run a
 * paired bootstrap between two runs; `compare` exits 1 when the whole 95% interval of the difference is below
 * zero, which is the local regression gate (decision D7: no CI minutes, no deploy key). Query embeddings are
 * cached in the private store, so a rerun does not call the embedding API. The test split needs `--final` so it
 * is not used for tuning by accident. A run with search errors is refused unless `--allow-errors` is given.
 * A script, not `src/`, so it reads `process.env` directly. Needs the eval database from `.env.local`.
 *
 * Used by: `pnpm eval:retrieval:v3`.
 */
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { goldQuerySchema } from '@/services/eval/gold/query-set';
import { withEmbeddingCache, type CacheStats } from '@/services/eval/retrieval/embed-cache';
import { compareRuns, runHarness, type System, type Unit } from '@/services/eval/retrieval/harness';
import type { UnitScore } from '@/services/eval/retrieval/score';
import { resolveStoreDir } from '@/services/eval/private-store/store';
import { writeRunRecord } from '@/services/eval/run-record';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const work = () => path.join(store(), 'work', 'wp11');
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);

const SYSTEMS = [
  'vector',
  'fts',
  'fts-rewrite',
  'hybrid',
  'hybrid-no-diversity',
  'hybrid-rerank',
] as const;
const DEFAULT_SYSTEMS = ['vector', 'fts', 'hybrid', 'hybrid-no-diversity'];
const SHOWN = [
  'recall@5',
  'recall@8',
  'recall@20',
  'ndcg@5',
  'ndcg@8',
  'mrr',
  'judged@8',
  'non-empty',
];

interface RunFile {
  name: string;
  dataset: string;
  datasetHash: string;
  split: string;
  gitSha: string;
  createdAt: string;
  systems: Record<string, UnitScore[]>;
}

function datasetDir(): { dir: string; version: string } {
  const root = path.join(store(), 'datasets', 'gold-v3');
  const version =
    opt('dataset') ?? (existsSync(root) ? readdirSync(root).sort().at(-1) : undefined);
  if (!version)
    throw new Error('No gold-v3 dataset in the store. Run `pnpm eval:gold build` first.');
  const dir = path.join(root, version);
  if (!existsSync(dir)) throw new Error(`Dataset gold-v3@${version} not found`);
  return { dir, version };
}

const jsonl = <T>(f: string): T[] =>
  readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);

const fmt = (x: number) => x.toFixed(3);

async function cmdRun() {
  const name = opt('name');
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('Pass --name=<lowercase-label>');
  const split = opt('split') ?? 'dev';
  if (split !== 'dev' && split !== 'test') throw new Error('--split must be dev or test');
  if (split === 'test' && !flag('final'))
    throw new Error('The test split is for final reporting only. Add --final if this is that run.');
  const runFile = path.join(work(), 'runs', `${name}.json`);
  if (existsSync(runFile)) throw new Error(`Run "${name}" already exists. Pick a new name.`);
  const wanted = (opt('systems')?.split(',') ?? DEFAULT_SYSTEMS).map((s) => s.trim());
  for (const s of wanted)
    if (!(SYSTEMS as readonly string[]).includes(s)) throw new Error(`Unknown system "${s}"`);

  const { dir, version } = datasetDir();
  const manifest = JSON.parse(readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8')) as {
    datasetHash: string;
  };
  const queries = jsonl<unknown>(path.join(dir, 'queries.jsonl'))
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'qa' && q.split === split && q.phones.length > 0);
  const qrels = new Map<string, Map<string, number>>();
  for (const r of jsonl<{ queryId: string; key: string; grade: number }>(
    path.join(dir, 'qrels.jsonl'),
  )) {
    const m = qrels.get(r.queryId) ?? new Map<string, number>();
    m.set(r.key, r.grade);
    qrels.set(r.queryId, m);
  }
  const units: Unit[] = queries.flatMap((q) =>
    q.phones.map((slug) => ({
      unitId: `${q.id}|${slug}`,
      queryId: q.id,
      query: q.text,
      phoneSlug: slug,
    })),
  );

  const [{ getPostgres }, { getLlm }, { logger }, retrieval, { env }] = await Promise.all([
    import('@/services/db/client'),
    import('@/services/llm'),
    import('@/services/logger'),
    import('@/services/retrieval'),
    import('@/env'),
  ]);
  const { chunkKey } = await import('@/services/eval/gold/pooling');
  const sql = getPostgres();
  const log = logger.child({ component: 'eval-retrieval-v3' });

  // Query embedding cache in the private store.
  const cacheFile = path.join(work(), 'embeddings.jsonl');
  mkdirSync(work(), { recursive: true });
  const vectors = new Map<string, readonly number[]>();
  if (existsSync(cacheFile))
    for (const r of jsonl<{ k: string; v: number[] }>(cacheFile)) vectors.set(r.k, r.v);
  const stats: CacheStats = { hits: 0, misses: 0 };
  const llm = withEmbeddingCache(
    getLlm(),
    {
      get: (k) => vectors.get(k),
      set: (k, v) => {
        vectors.set(k, v);
        appendFileSync(cacheFile, JSON.stringify({ k, v }) + '\n');
      },
    },
    env.LLM_EMBEDDING_MODEL,
    stats,
  );

  const vector = new retrieval.VectorSearch({ sql, log }, { withEmbeddings: false });
  const fts = new retrieval.FtsSearch({ sql, log });
  // Plan 35 WP-21: the salient-term OR query, always on here so it can be compared with `fts`.
  const ftsRewrite = new retrieval.FtsSearch({ sql, log, rewrite: true });
  const hybrid = new retrieval.HybridRetriever({
    vector,
    fts,
    llm,
    log,
    sql,
    embeddingModel: env.LLM_EMBEDDING_MODEL,
  });
  const phoneIds = new Map<string, string>();
  const phoneId = async (slug: string) => {
    if (!phoneIds.has(slug)) {
      const [p] = await sql<{ id: string }[]>`select id from phones where slug = ${slug}`;
      if (!p) throw new Error(`Phone "${slug}" not in the database`);
      phoneIds.set(slug, p.id);
    }
    return phoneIds.get(slug)!;
  };
  const hashes = new Map<string, string | null>();
  const keys = async (
    cs: readonly { chunkId: string; sourceId: string; text: string }[],
  ): Promise<string[]> => {
    const need = cs.filter((c) => !hashes.has(c.chunkId)).map((c) => c.chunkId);
    if (need.length > 0) {
      const rows = await sql<
        { id: string; content_hash: string | null }[]
      >`select id, content_hash from chunks where id in ${sql(need)}`;
      for (const r of rows) hashes.set(r.id, r.content_hash);
    }
    return cs.map((c) => chunkKey({ ...c, contentHash: hashes.get(c.chunkId) ?? null }));
  };
  const hybridSystem = (
    label: string,
    options: (k: number) => Record<string, unknown>,
  ): System => ({
    name: label,
    search: async (q, slug, k) =>
      keys(
        (
          await hybrid.search({
            phoneId: await phoneId(slug),
            query: q,
            options: options(k) as never,
          })
        ).chunks,
      ),
  });
  const all: Record<string, System> = {
    vector: {
      name: 'vector',
      search: async (q, slug, k) => {
        const e = await llm.embed(
          [q],
          env.LLM_EMBEDDING_MODEL,
          { area: 'Eval', feature: 'Retrieval v3', source: 'eval-retrieval-v3' },
          { taskType: 'RETRIEVAL_QUERY' },
        );
        return keys(
          await vector.search({
            phoneId: await phoneId(slug),
            query: q,
            k,
            queryEmbedding: e.embeddings[0],
          }),
        );
      },
    },
    fts: {
      name: 'fts',
      search: async (q, slug, k) =>
        keys(await fts.search({ phoneId: await phoneId(slug), query: q, k })),
    },
    'fts-rewrite': {
      name: 'fts-rewrite',
      search: async (q, slug, k) =>
        keys(await ftsRewrite.search({ phoneId: await phoneId(slug), query: q, k })),
    },
    hybrid: hybridSystem('hybrid', (k) => ({ targetResults: k, rerank: 'off' })),
    'hybrid-no-diversity': hybridSystem('hybrid-no-diversity', (k) => ({
      targetResults: k,
      rerank: 'off',
      mmrLambda: 1,
    })),
    'hybrid-rerank': hybridSystem('hybrid-rerank', (k) => ({ targetResults: k, rerank: 'llm' })),
  };

  out(`gold-v3@${version}, split ${split}: ${units.length} units from ${queries.length} queries`);
  const result = await runHarness({
    systems: wanted.map((s) => all[s]!),
    units,
    qrels,
    uniqueK: 8,
    onProgress: (d, t) => {
      if (d % 25 === 0 || d === t) out(`  ${d}/${t} units`);
    },
  });
  await sql.end({ timeout: 2 });

  out(
    `scored ${result.unitsScored} units; skipped ${result.unitsSkippedUnlabelled} with no labels`,
  );
  out(`query embeddings: ${stats.hits} cached, ${stats.misses} new`);
  for (const s of result.systems) {
    out(`\n${s.name}${s.searchErrors ? `  (${s.searchErrors} SEARCH ERRORS)` : ''}`);
    for (const m of SHOWN) {
      const a = s.metrics[m];
      if (a)
        out(`  ${m.padEnd(10)} ${fmt(a.mean)}  [${fmt(a.ci95[0])}, ${fmt(a.ci95[1])}]  n=${a.n}`);
    }
    const u = result.unique[s.name];
    if (u) out(`  unique relevant finds in top 8: ${u.unique} of ${u.found}`);
  }
  const errors = result.systems.reduce((n, s) => n + s.searchErrors, 0);
  if (errors > 0 && !flag('allow-errors'))
    throw new Error(
      `${errors} searches failed; nothing was saved. Fix the cause or pass --allow-errors.`,
    );

  const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim();
  const file: RunFile = {
    name,
    dataset: version,
    datasetHash: manifest.datasetHash,
    split,
    gitSha,
    createdAt: new Date().toISOString(),
    systems: Object.fromEntries(result.systems.map((s) => [s.name, [...s.units]])),
  };
  mkdirSync(path.dirname(runFile), { recursive: true });
  writeFileSync(runFile, JSON.stringify(file));
  out(`\nSaved run "${name}" in the private store.`);

  if (flag('record')) {
    if (result.unitsScored === 0) throw new Error('No scored units; not writing a run record.');
    const metrics: Record<string, { value: number; ci95: [number, number] }> = {};
    for (const s of result.systems)
      for (const [m, a] of Object.entries(s.metrics))
        metrics[`${s.name}.${m}`] = { value: a.mean, ci95: a.ci95 };
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'retrieval-v3',
      gitSha,
      datasetHash: manifest.datasetHash,
      split,
      n: result.unitsScored,
      metrics,
      models: { embedding: env.LLM_EMBEDDING_MODEL },
      timestamp: file.createdAt,
    });
    out(`Run record written: eval-runs/${rec.runId}.json (cite it as [run:${rec.runId}])`);
  }
}

function cmdCompare() {
  const load = (n?: string): RunFile => {
    if (!n) throw new Error('Pass --base=<run> and --head=<run>');
    const f = path.join(work(), 'runs', `${n}.json`);
    if (!existsSync(f)) throw new Error(`Run "${n}" not found`);
    return JSON.parse(readFileSync(f, 'utf8')) as RunFile;
  };
  const base = load(opt('base'));
  const head = load(opt('head'));
  if (base.datasetHash !== head.datasetHash || base.split !== head.split)
    throw new Error('The two runs used different datasets or splits; they cannot be compared.');
  const only = opt('system');
  let bad = 0;
  for (const [sys, units] of Object.entries(head.systems)) {
    if (only && sys !== only) continue;
    const b = base.systems[sys];
    if (!b) continue;
    out(`\n${sys}: ${base.name} -> ${head.name}`);
    for (const c of compareRuns(b, units)) {
      if (!c.diff) {
        out(`  ${c.metric.padEnd(10)} no shared units`);
        continue;
      }
      const sign = c.diff.meanDiff >= 0 ? '+' : '';
      out(
        `  ${c.metric.padEnd(10)} ${sign}${fmt(c.diff.meanDiff)}  95% [${fmt(c.diff.ci95[0])}, ${fmt(c.diff.ci95[1])}]  n=${c.diff.n}${c.regressed ? '  REGRESSION' : ''}`,
      );
      if (c.regressed) bad += 1;
    }
  }
  if (bad > 0) process.exitCode = 1;
}

async function main() {
  const [cmd] = args.filter((a) => !a.startsWith('--'));
  if (cmd === 'run') return cmdRun();
  if (cmd === 'compare') return cmdCompare();
  out(
    [
      'Usage:',
      '  pnpm eval:retrieval:v3 run --name=<label> [--split=dev|test --final] [--systems=a,b] [--dataset=<version>] [--record] [--allow-errors]',
      '  pnpm eval:retrieval:v3 compare --base=<run> --head=<run> [--system=<name>]   (exit 1 on a regression)',
      `Systems: ${SYSTEMS.join(', ')} (default: ${DEFAULT_SYSTEMS.join(', ')}; hybrid-rerank spends Gemini quota)`,
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
