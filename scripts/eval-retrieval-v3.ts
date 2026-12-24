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
 * The hybrid systems search with the live app's settings (the constants `answer-stream.ts` uses), so they return as many
 * passages as an answer is given and their @20 figures equal that depth. Runs made before that change asked the
 * hybrid retriever for 20 results and are not comparable with later ones.
 * A script, not `src/`, so it reads `process.env` directly. Needs the eval database from `.env.local`.
 *
 * `rerank-decision` (Plan 35 WP-24) reads a run that has `hybrid` and `hybrid-rerank` and applies the plan's rule:
 * keep the LLM reranker only if recall@8 and nDCG@8 both improve with a paired interval above zero and the added
 * p95 latency is within `--max-added-p95-ms`. `hybrid-rerank` is paced (`--rerank-rpm`, default 4 for the free
 * Gemini limit of 5 per minute) and each rerank call comes out of the `nightly` call budget (`--pool`).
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
import {
  compareRuns,
  runHarness,
  type LatencySummary,
  type System,
  type Unit,
} from '@/services/eval/retrieval/harness';
import { decideRerank } from '@/services/eval/retrieval/rerank-decision';
import { CallBudget, ledgerPath } from '@/services/eval/private-store/call-budget';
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
  /** Wall-clock search time per system (milliseconds), when measured. */
  latencyMs?: Record<string, LatencySummary | null>;
  /** Share of `hybrid-rerank` searches where the rerank was applied instead of falling back to MMR. */
  rerankAppliedShare?: number | null;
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

  const [{ getPostgres }, { getLlm }, { logger }, retrieval, { env }, constants] =
    await Promise.all([
      import('@/services/db/client'),
      import('@/services/llm'),
      import('@/services/logger'),
      import('@/services/retrieval'),
      import('@/env'),
      import('@/lib/constants'),
    ]);
  // The same values the answer pipeline passes to the retriever (`src/services/chat/answer-stream.ts`).
  const live = {
    kPerRetriever: constants.RETRIEVAL_TOP_K_PRE_RERANK,
    targetResults: constants.RETRIEVAL_TOP_K_POST_RERANK,
    minDistinctSources: constants.MIN_DISTINCT_SOURCES_IN_CONTEXT,
    mmrLambda: constants.MMR_LAMBDA,
  };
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
  // The rerank step spends one chat call per search: take it from the call budget and pace it.
  const budget = new CallBudget(ledgerPath(store()));
  const pool = opt('pool') ?? 'nightly';
  const budgetedLlm = Object.assign(Object.create(llm) as typeof llm, {
    structured: ((input: Parameters<typeof llm.structured>[0]) => {
      budget.reserve(pool, 1);
      return llm.structured(input);
    }) as typeof llm.structured,
  });
  const hybridRerank = new retrieval.HybridRetriever({
    vector,
    fts,
    llm: budgetedLlm,
    log,
    sql,
    embeddingModel: env.LLM_EMBEDDING_MODEL,
  });
  const rerankOutcome = { applied: 0, searches: 0 };
  const hybridSystem = (
    label: string,
    options: Record<string, unknown>,
    retriever: typeof hybrid = hybrid,
    extra: Partial<System> = {},
  ): System => ({
    name: label,
    ...extra,
    search: async (q, slug) => {
      const res = await retriever.search({
        phoneId: await phoneId(slug),
        query: q,
        options: { ...live, ...options } as never,
      });
      if (label === 'hybrid-rerank') {
        rerankOutcome.searches += 1;
        if (res.debug?.llmRerank?.applied) rerankOutcome.applied += 1;
      }
      return keys(res.chunks);
    },
  });
  const rerankRpm = Number(opt('rerank-rpm') ?? 4);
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
    hybrid: hybridSystem('hybrid', { rerank: 'off' }),
    'hybrid-no-diversity': hybridSystem('hybrid-no-diversity', { rerank: 'off', mmrLambda: 1 }),
    'hybrid-rerank': hybridSystem('hybrid-rerank', { rerank: 'llm' }, hybridRerank, {
      minIntervalMs: Math.ceil(60_000 / rerankRpm),
    }),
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
    if (s.latencyMs)
      out(
        `  search time ms: p50 ${Math.round(s.latencyMs.p50)}, p95 ${Math.round(s.latencyMs.p95)}  n=${s.latencyMs.n}`,
      );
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
    latencyMs: Object.fromEntries(result.systems.map((s) => [s.name, s.latencyMs])),
    rerankAppliedShare: wanted.includes('hybrid-rerank')
      ? rerankOutcome.searches > 0
        ? rerankOutcome.applied / rerankOutcome.searches
        : null
      : undefined,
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

function cmdRerankDecision() {
  const name = opt('name');
  if (!name) throw new Error('Pass --name=<run that has hybrid and hybrid-rerank>');
  const f = path.join(work(), 'runs', `${name}.json`);
  if (!existsSync(f)) throw new Error(`Run "${name}" not found`);
  const run = JSON.parse(readFileSync(f, 'utf8')) as RunFile;
  const base = run.systems.hybrid;
  const head = run.systems['hybrid-rerank'];
  if (!base || !head) throw new Error('The run needs both the hybrid and hybrid-rerank systems.');
  const d = decideRerank({
    baseline: base,
    reranked: head,
    baselineP95Ms: run.latencyMs?.hybrid?.p95 ?? null,
    rerankedP95Ms: run.latencyMs?.['hybrid-rerank']?.p95 ?? null,
    appliedShare: run.rerankAppliedShare ?? null,
    maxAddedP95Ms: opt('max-added-p95-ms') ? Number(opt('max-added-p95-ms')) : undefined,
  });
  const show = (label: string, x: typeof d.recall) =>
    out(
      x
        ? `  ${label} ${x.meanDiff >= 0 ? '+' : ''}${fmt(x.meanDiff)}  95% [${fmt(x.ci95[0])}, ${fmt(x.ci95[1])}]  n=${x.n}`
        : `  ${label} no shared units`,
    );
  out(`hybrid -> hybrid-rerank in run "${name}" (${run.split} split)`);
  show('recall@8', d.recall);
  show('ndcg@8  ', d.ndcg);
  out(
    `  added p95 latency: ${d.addedP95Ms === null ? 'not measured' : `${Math.round(d.addedP95Ms)} ms`}`,
  );
  out(
    `\nDecision: ${d.decision.toUpperCase()}${d.reasons.length ? ` (${d.reasons.join('; ')})` : ''}`,
  );
  if (d.decision === 'delete')
    out(
      'If this was the dev split, confirm once on the test split (--split=test --final) before deleting llm-rerank.ts.',
    );
  if (d.decision === 'delete') process.exitCode = 1;
}

async function main() {
  const [cmd] = args.filter((a) => !a.startsWith('--'));
  if (cmd === 'rerank-decision') return cmdRerankDecision();
  if (cmd === 'run') return cmdRun();
  if (cmd === 'compare') return cmdCompare();
  out(
    [
      'Usage:',
      '  pnpm eval:retrieval:v3 run --name=<label> [--split=dev|test --final] [--systems=a,b] [--dataset=<version>] [--record] [--allow-errors]',
      '  pnpm eval:retrieval:v3 compare --base=<run> --head=<run> [--system=<name>]   (exit 1 on a regression)',
      '  pnpm eval:retrieval:v3 run --name=<label> --systems=hybrid,hybrid-rerank [--rerank-rpm=4] [--pool=nightly]',
      '  pnpm eval:retrieval:v3 rerank-decision --name=<label> [--max-added-p95-ms=1500]   (exit 1 when the answer is delete)',
      `Systems: ${SYSTEMS.join(', ')} (default: ${DEFAULT_SYSTEMS.join(', ')}; hybrid-rerank spends Gemini quota)`,
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
