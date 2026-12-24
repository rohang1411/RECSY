#!/usr/bin/env tsx
/**
 * Fusion tuning and calibrated abstention (Plan 35 WP-22).
 *
 * Contents: `collect`, `grid`, `confirm`, `abstain fit`, `abstain evaluate`. Run `pnpm eval:tuning` for usage.
 *
 * Notes: `collect` runs the real vector search (with embeddings), FTS search and the full hybrid retriever once per
 * labelled query/phone unit of the gold-v3 dataset and stores the candidate lists and the retrieval signals in
 * `$EVAL_PRIVATE_DIR/work/wp22/<name>/`. Everything after that is offline: `grid` replays RRF weights and k, MMR
 * lambda over the stored lists and recommends a cell only if its paired-bootstrap gain over the defaults is above
 * zero; it also prints recall and nDCG for several final-K values for the owner to weigh against prompt size.
 * `confirm` scores the dev winner once on a test collection (needs `--final`). `abstain fit` fits the logistic gate on
 * dev signals with out-of-fold threshold selection at `--target` false-abstain rate (default 0.05, the owner's
 * choice), compares it with the old rule, and with `--write-model` stores the coefficients in
 * `src/services/chat/abstention-model.json` together with the run record ID. `abstain evaluate` checks the model on
 * a test collection. Query embeddings come from the cache of `eval:retrieval:v3`, so a rerun costs no embedding calls.
 * A script, not `src/`, so it reads `process.env` directly. `collect` needs the eval database and a Gemini key.
 *
 * Used by: `pnpm eval:tuning`.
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

import { ABSTAIN_FEATURES, legacyAbstains, scoreWithModel } from '@/services/chat/abstention-model';
import { goldQuerySchema } from '@/services/eval/gold/query-set';
import { resolveStoreDir, sha256 } from '@/services/eval/private-store/store';
import { withEmbeddingCache, type CacheStats } from '@/services/eval/retrieval/embed-cache';
import { scoreUnit, pairedDifference } from '@/services/eval/retrieval/score';
import { writeRunRecord } from '@/services/eval/run-record';
import {
  evaluateAbstention,
  fitAbstention,
  type AbstentionRow,
  type Rate,
} from '@/services/eval/tuning/abstention';
import { gridSearch, kSweep } from '@/services/eval/tuning/grid';
import {
  DEFAULT_FUSION,
  replayHybrid,
  type FusionParams,
  type StoredChunk,
  type UnitCandidates,
} from '@/services/eval/tuning/replay';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const wp11 = () => path.join(store(), 'work', 'wp11');
const runDir = (name: string) => path.join(store(), 'work', 'wp22', name);
const allArgs = process.argv.slice(2);
const pos = allArgs.filter((a) => !a.startsWith('--'));
const flag = (n: string) => allArgs.includes(`--${n}`);
const opt = (n: string) => allArgs.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);
const fmt = (x: number) => x.toFixed(3);
const fmtR = (r: Rate) =>
  r.value === null
    ? 'n/a'
    : `${fmt(r.value)}  [${fmt(r.ci95![0])}, ${fmt(r.ci95![1])}]  ${r.num}/${r.den}`;

const jsonl = <T>(f: string): T[] =>
  existsSync(f)
    ? readFileSync(f, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T)
    : [];

function nameArg(key = 'name'): string {
  const name = opt(key);
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error(`Pass --${key}=<lowercase-label>`);
  return name;
}

function datasetDir(): { dir: string; version: string; hash: string } {
  const root = path.join(store(), 'datasets', 'gold-v3');
  const version =
    opt('dataset') ?? (existsSync(root) ? readdirSync(root).sort().at(-1) : undefined);
  if (!version)
    throw new Error('No gold-v3 dataset in the store. Run `pnpm eval:gold build` first.');
  const dir = path.join(root, version);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8')) as {
    datasetHash: string;
  };
  return { dir, version, hash: manifest.datasetHash };
}

function loadQrels(dir: string): Map<string, Map<string, number>> {
  const qrels = new Map<string, Map<string, number>>();
  for (const r of jsonl<{ queryId: string; key: string; grade: number }>(
    path.join(dir, 'qrels.jsonl'),
  )) {
    const m = qrels.get(r.queryId) ?? new Map<string, number>();
    m.set(r.key, r.grade);
    qrels.set(r.queryId, m);
  }
  return qrels;
}

/** qrels per unit: a unit is `<queryId>|<phoneSlug>`; labels are per query, so every unit of a query shares them. */
const unitQrels = (qrels: Map<string, Map<string, number>>, units: readonly UnitCandidates[]) =>
  new Map(
    units.map((u) => [u.unitId, qrels.get(u.unitId.split('|')[0]!) ?? new Map<string, number>()]),
  );

interface SignalRow {
  unitId: string;
  queryId: string;
  answerable: boolean;
  signals: AbstentionRow['signals'];
}

async function cmdCollect() {
  const name = nameArg();
  const split = opt('split') ?? 'dev';
  if (split !== 'dev' && split !== 'test') throw new Error('--split must be dev or test');
  if (split === 'test' && !flag('final'))
    throw new Error('The test split is for final reporting only. Add --final if this is that run.');
  const limit = Number(opt('limit') ?? Infinity);
  const { dir } = datasetDir();
  const queries = jsonl<unknown>(path.join(dir, 'queries.jsonl'))
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'qa' && q.split === split && q.phones.length > 0);
  const units = queries
    .flatMap((q) => q.phones.map((slug) => ({ q, slug, unitId: `${q.id}|${slug}` })))
    .slice(0, limit);
  const d = runDir(name);
  mkdirSync(d, { recursive: true });
  const candFile = path.join(d, 'candidates.jsonl');
  const sigFile = path.join(d, 'signals.jsonl');
  const done = new Set(jsonl<UnitCandidates>(candFile).map((u) => u.unitId));

  const [{ getPostgres }, { getLlm }, { logger }, retrieval, { env }, { chunkKey }] =
    await Promise.all([
      import('@/services/db/client'),
      import('@/services/llm'),
      import('@/services/logger'),
      import('@/services/retrieval'),
      import('@/env'),
      import('@/services/eval/gold/pooling'),
    ]);
  const sql = getPostgres();
  const log = logger.child({ component: 'eval-tuning' });
  const cacheFile = path.join(wp11(), 'embeddings.jsonl');
  const vectors = new Map<string, readonly number[]>();
  for (const r of jsonl<{ k: string; v: number[] }>(cacheFile)) vectors.set(r.k, r.v);
  const stats: CacheStats = { hits: 0, misses: 0 };
  mkdirSync(wp11(), { recursive: true });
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
  const vector = new retrieval.VectorSearch({ sql, log }, { withEmbeddings: true });
  const fts = new retrieval.FtsSearch({ sql, log, rewrite: flag('fts-rewrite') });
  const hybrid = new retrieval.HybridRetriever({
    vector: new retrieval.VectorSearch({ sql, log }, { withEmbeddings: false }),
    fts,
    llm,
    log,
    sql,
    embeddingModel: env.LLM_EMBEDDING_MODEL,
  });
  const hashes = new Map<string, string | null>();
  const keyed = async (
    cs: readonly {
      chunkId: string;
      sourceId: string;
      text: string;
      score: number;
      embedding?: readonly number[];
    }[],
  ): Promise<StoredChunk[]> => {
    const need = cs.filter((c) => !hashes.has(c.chunkId)).map((c) => c.chunkId);
    if (need.length > 0) {
      const rows = await sql<{ id: string; content_hash: string | null }[]>`
        select id, content_hash from chunks where id in ${sql(need)}`;
      for (const r of rows) hashes.set(r.id, r.content_hash);
    }
    return cs.map((c) => ({
      key: chunkKey({ ...c, contentHash: hashes.get(c.chunkId) ?? null }),
      chunkId: c.chunkId,
      sourceId: c.sourceId,
      score: c.score,
      ...(c.embedding && c.embedding.length > 0 ? { embedding: [...c.embedding] } : {}),
    }));
  };
  const phoneIds = new Map<string, string>();
  const phoneId = async (slug: string) => {
    if (!phoneIds.has(slug)) {
      const [p] = await sql<{ id: string }[]>`select id from phones where slug = ${slug}`;
      if (p) phoneIds.set(slug, p.id);
    }
    return phoneIds.get(slug);
  };

  let n = 0;
  for (const u of units) {
    if (done.has(u.unitId)) continue;
    const pid = await phoneId(u.slug);
    // Some gold questions are about a phone the catalog does not have; there is nothing to search.
    if (!pid) {
      out(`  skipped ${u.unitId}: phone not in the database`);
      continue;
    }
    const e = await llm.embed(
      [u.q.text],
      env.LLM_EMBEDDING_MODEL,
      { area: 'Eval', feature: 'Tuning', source: 'eval-tuning' },
      { taskType: 'RETRIEVAL_QUERY' },
    );
    const [v, f] = await Promise.all([
      vector.search({ phoneId: pid, query: u.q.text, k: 30, queryEmbedding: e.embeddings[0] }),
      fts.search({ phoneId: pid, query: u.q.text, k: 30 }),
    ]);
    const cand: UnitCandidates = { unitId: u.unitId, vector: await keyed(v), fts: await keyed(f) };
    appendFileSync(candFile, JSON.stringify(cand) + '\n');
    const h = await hybrid.search({ phoneId: pid, query: u.q.text });
    const sig: SignalRow = {
      unitId: u.unitId,
      queryId: u.q.id,
      answerable: u.q.answerability === 'answerable',
      signals: {
        vectorMax: h.debug.vector.maxSimilarity,
        vectorThird: h.debug.vector.thirdSimilarity,
        // The same signals the refusal gate reads (`src/services/chat/crag-gate.ts`).
        ftsCount: h.debug.fts.allWordsCount ?? h.debug.fts.count,
        ftsTopRank: h.debug.fts.allWordsTopRank ?? h.debug.fts.topRank,
        chunkCount: h.chunks.length,
      },
    };
    appendFileSync(sigFile, JSON.stringify(sig) + '\n');
    n += 1;
    if (n % 25 === 0) out(`  ${n}/${units.length - done.size}`);
  }
  await sql.end({ timeout: 2 });
  out(
    `Collected ${n} new units (${done.size} already stored). Embeddings: ${stats.hits} cached, ${stats.misses} new.`,
  );
}

function loadCandidates(name: string) {
  const f = path.join(runDir(name), 'candidates.jsonl');
  const units = jsonl<UnitCandidates>(f);
  if (units.length === 0) throw new Error(`No candidates in ${f}. Run \`collect\` first.`);
  return units;
}

function cmdGrid() {
  const name = nameArg();
  const { dir } = datasetDir();
  const units = loadCandidates(name);
  const r = gridSearch({ units, qrels: unitQrels(loadQrels(dir), units) });
  out(`${r.unitsScored} labelled units`);
  out(`defaults: nDCG@8 ${fmt(r.baseline.meanNdcg8)}  (${JSON.stringify(r.baseline.params)})`);
  for (const c of r.cells.slice(0, 8))
    out(
      `  ${fmt(c.meanNdcg8)}  rrfK=${c.params.rrfK} wVector=${c.params.wVector} lambda=${c.params.mmrLambda}`,
    );
  if (r.gain)
    out(
      `best minus defaults: ${fmt(r.gain.meanDiff)}  95% [${fmt(r.gain.ci95[0])}, ${fmt(r.gain.ci95[1])}]`,
    );
  out(
    r.recommend
      ? 'RECOMMEND the best cell (gain interval above zero); confirm once on test.'
      : 'KEEP the defaults (no cell beats them with an interval above zero).',
  );
  writeFileSync(
    path.join(runDir(name), 'best.json'),
    JSON.stringify({ recommend: r.recommend, params: r.best.params }, null, 2),
  );
  out(
    'Recall and nDCG by final K under the best parameters (a trade-off against prompt size, not chosen automatically):',
  );
  for (const row of kSweep({
    units,
    qrels: unitQrels(loadQrels(dir), units),
    params: r.best.params,
    ks: [5, 6, 8, 10, 12],
  }))
    out(`  K=${String(row.k).padEnd(2)} recall ${fmt(row.recall)}  ndcg ${fmt(row.ndcg)}`);
}

function cmdConfirm() {
  if (!flag('final'))
    throw new Error('confirm uses the test split. Add --final if this is the final run.');
  const devName = nameArg();
  const testName = nameArg('test-name');
  const best = JSON.parse(readFileSync(path.join(runDir(devName), 'best.json'), 'utf8')) as {
    params: FusionParams;
  };
  const { dir, hash } = datasetDir();
  const units = loadCandidates(testName);
  const qrels = unitQrels(loadQrels(dir), units);
  const score = (p: FusionParams) =>
    units.flatMap((u) => {
      const g = qrels.get(u.unitId);
      return g && g.size > 0 ? [scoreUnit(u.unitId, replayHybrid(u, p), g)] : [];
    });
  const base = score(DEFAULT_FUSION);
  const head = score(best.params);
  const d = pairedDifference(base, head, 'ndcg@8');
  out(`test units: ${base.length}`);
  if (!d) throw new Error('No shared labelled units on the test collection.');
  out(`nDCG@8 best minus defaults: ${fmt(d.meanDiff)}  95% [${fmt(d.ci95[0])}, ${fmt(d.ci95[1])}]`);
  const confirmed = d.ci95[0] > 0;
  out(confirmed ? 'CONFIRMED: apply these parameters.' : 'NOT confirmed: keep the defaults.');
  if (flag('record')) {
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'fusion-tuning-confirm',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: hash,
      split: 'test',
      n: d.n,
      metrics: { 'ndcg@8-gain-over-defaults': { value: d.meanDiff, ci95: d.ci95 } },
      timestamp: new Date().toISOString(),
    });
    out(`wrote eval-runs/${rec.runId}.json`);
  }
}

function signalRows(name: string): AbstentionRow[] {
  const rows = jsonl<SignalRow>(path.join(runDir(name), 'signals.jsonl'));
  if (rows.length === 0) throw new Error('No signals stored. Run `collect` first.');
  return rows.map((r) => ({ queryId: r.unitId, signals: r.signals, answerable: r.answerable }));
}

function cmdAbstain() {
  const sub = pos[1];
  const target = Number(opt('target') ?? 0.05);
  if (sub === 'fit') {
    const name = nameArg();
    const rows = signalRows(name);
    const fit = fitAbstention(rows, { targetFalseAbstain: target });
    out(`${rows.length} dev rows; target false-abstain rate ${target}`);
    out(
      `coefficients (${ABSTAIN_FEATURES.join(', ')}): ${fit.model.weights.map((w) => w.toFixed(3)).join(', ')}; intercept ${fit.model.intercept.toFixed(3)}; threshold ${fit.threshold.toFixed(3)}`,
    );
    out('out-of-fold, calibrated:');
    out(`  false-abstain  ${fmtR(fit.crossValidated.falseAbstain)}`);
    out(`  caught         ${fmtR(fit.crossValidated.abstainRecall)}`);
    out(
      `  AUC            ${fit.crossValidated.auc === null ? 'n/a' : fmt(fit.crossValidated.auc)}`,
    );
    out('old rule, same rows:');
    out(`  false-abstain  ${fmtR(fit.legacy.falseAbstain)}`);
    out(`  caught         ${fmtR(fit.legacy.abstainRecall)}`);
    const file = {
      version: 1,
      runId: '',
      features: [...ABSTAIN_FEATURES],
      weights: fit.model.weights,
      intercept: fit.model.intercept,
      threshold: fit.threshold,
      targetFalseAbstain: target,
    };
    writeFileSync(
      path.join(runDir(name), 'abstention-model.candidate.json'),
      JSON.stringify(file, null, 2),
    );
    if (flag('write-model')) {
      const { hash } = datasetDir();
      const cv = fit.crossValidated;
      const metrics: Record<string, { value: number; ci95: [number, number] | null }> = {};
      const add = (k: string, r: Rate) => {
        if (r.value !== null) metrics[k] = { value: r.value, ci95: r.ci95 };
      };
      add('cv-false-abstain-rate', cv.falseAbstain);
      add('cv-abstain-recall', cv.abstainRecall);
      add('legacy-false-abstain-rate', fit.legacy.falseAbstain);
      add('legacy-abstain-recall', fit.legacy.abstainRecall);
      if (cv.auc !== null) metrics['cv-auc'] = { value: cv.auc, ci95: null };
      const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
        kind: 'abstention-fit',
        gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
        datasetHash: hash,
        split: 'dev',
        n: rows.length,
        metrics,
        configHash: sha256(JSON.stringify(file)).slice(0, 16),
        timestamp: new Date().toISOString(),
      });
      writeFileSync(
        path.join(repoRoot, 'src', 'services', 'chat', 'abstention-model.json'),
        JSON.stringify({ model: { ...file, runId: rec.runId } }, null, 2) + '\n',
      );
      out(
        `wrote the model with run ${rec.runId}; review the change and commit it (the gate switches to it only then).`,
      );
    }
    return;
  }
  if (sub === 'evaluate') {
    if (!flag('final'))
      throw new Error('evaluate uses the test split. Add --final if this is the final run.');
    const dev = nameArg();
    const rows = signalRows(nameArg('test-name'));
    const file = JSON.parse(
      readFileSync(path.join(runDir(dev), 'abstention-model.candidate.json'), 'utf8'),
    ) as Parameters<typeof scoreWithModel>[0];
    const model = evaluateAbstention(rows, (r) => scoreWithModel(file, r.signals));
    const legacy = evaluateAbstention(rows, (r) => ({ abstain: legacyAbstains(r.signals) }));
    out(`${rows.length} test rows`);
    out(
      `calibrated  false-abstain ${fmtR(model.falseAbstain)}   caught ${fmtR(model.abstainRecall)}   AUC ${model.auc === null ? 'n/a' : fmt(model.auc)}`,
    );
    out(
      `old rule    false-abstain ${fmtR(legacy.falseAbstain)}   caught ${fmtR(legacy.abstainRecall)}`,
    );
    return;
  }
  throw new Error('Usage: eval:tuning abstain fit|evaluate ...');
}

async function main() {
  const cmd = pos[0];
  if (cmd === 'collect') return cmdCollect();
  if (cmd === 'grid') return cmdGrid();
  if (cmd === 'confirm') return cmdConfirm();
  if (cmd === 'abstain') return cmdAbstain();
  out(
    [
      'Usage: pnpm eval:tuning <command>',
      '  collect --name=<l> [--split=dev|test --final] [--limit=N] [--fts-rewrite]   store candidates and retrieval signals',
      '  grid    --name=<l>                                  offline fusion grid on the dev collection (writes best.json)',
      '  confirm --name=<dev> --test-name=<test> --final [--record]   score the dev winner once on test',
      '  abstain fit --name=<l> [--target=0.05] [--write-model]   fit the calibrated gate on dev signals',
      '  abstain evaluate --name=<dev> --test-name=<test> --final   check the fitted gate on test signals',
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
