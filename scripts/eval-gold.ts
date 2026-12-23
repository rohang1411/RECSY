#!/usr/bin/env tsx
/**
 * Gold dataset v3 CLI (Plan 35 WP-10).
 *
 * Contents: `status`, `preflight`, `queries check`, `leakage`, `pool`, `label`, `review build|report|second|report-second`,
 * `build` and `publish`. Run `pnpm eval:gold` with no arguments for usage.
 *
 * Notes: everything private (queries, pooled passages, labels, human grades) lives under
 * `$EVAL_PRIVATE_DIR/work/wp10/` and is finalised into the store as dataset `gold-v3`; nothing is written into this
 * repository except `eval-runs/` records, which hold counts and metrics only. `pool` needs the eval database
 * (`.env.local`); `label` needs `GROQ_API_KEY` and/or `NVIDIA_NIM_API_KEY` and spends the `wp10-oneoff` call
 * budget (D6). `pool` and `label` save each finished item at once and commit the private store at intervals,
 * so a crash or a quota stop loses at most the item in flight; rerun the same command to resume. Judges are Groq `openai/gpt-oss-120b` and NVIDIA `nvidia/nemotron-3-ultra-550b-a55b`; pacing is set
 * below the limits measured with `pnpm eval:quota`. A script, not `src/`, so it reads `process.env` directly.
 *
 * Used by: `pnpm eval:gold`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ZodType } from 'zod';

import {
  adjudicationReport,
  buildBlindReviewHtml,
  parseHumanLabels,
  selectAdjudicationSample,
  withLatestGrades,
  type JudgedItem,
  type SampledItem,
} from '@/services/eval/gold/adjudication';
import { bootstrapKappa, type Pair } from '@/services/eval/gold/agreement';
import {
  benchmarkReadme,
  buildPublicBenchmark,
  DEFAULT_EXCERPT_WORDS,
} from '@/services/eval/gold/benchmark';
import { extractionGoldSchema, recommendationGoldSchema } from '@/services/eval/gold/task-gold';
import {
  labelSummary,
  resolveFinalLabels,
  toQrelsJsonl,
  type Qrel,
} from '@/services/eval/gold/dataset';
import {
  RequestPacer,
  appendJsonLine,
  JudgeRateLimitError,
  labelBatches,
  promptHash,
  readLedger,
  positionBias,
  lengthBias,
  type Batch,
} from '@/services/eval/gold/judge';
import { JUDGES, judgeClient, type JudgeName } from './lib/judges';
import { buildNuggetPrompt, parseNuggets, type NuggetRecord } from '@/services/eval/gold/nuggets';
import { checkLeakage, scanRepoTexts } from '@/services/eval/gold/leakage';
import {
  buildPool,
  poolStats,
  type PoolChunk,
  type PoolEntry,
  type PoolSystem,
  type RandomChunkSampler,
} from '@/services/eval/gold/pooling';
import {
  PLAN_35_TARGETS,
  checkComposition,
  goldQuerySchema,
  type GoldQuery,
} from '@/services/eval/gold/query-set';
import { CallBudget, DEFAULT_POOLS, ledgerPath } from '@/services/eval/private-store/call-budget';
import {
  commitStore,
  resolveStoreDir,
  sha256,
  writeDatasetVersion,
} from '@/services/eval/private-store/store';
import { writeRunRecord, wilsonInterval } from '@/services/eval/run-record';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const work = () => path.join(store(), 'work', 'wp10');
const file = (name: string) => path.join(work(), name);

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const num = (n: string, d: number) => (opt(n) === undefined ? d : Number(opt(n)));
const out = (s: string) => process.stdout.write(`${s}\n`);
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

function readJsonl<T>(f: string): T[] {
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}
/** Commits the private store. A failed commit is reported and never stops a run: the files are already on disk. */
function checkpoint(message: string) {
  try {
    commitStore(store(), message);
  } catch (e) {
    out(`warning: could not commit the private store: ${(e as Error).message.slice(0, 200)}`);
  }
}
/** Replaces a file in one step, so a crash leaves either the old content or the new. */
function writeAtomic(f: string, text: string) {
  writeFileSync(`${f}.tmp`, text);
  renameSync(`${f}.tmp`, f);
}
function writeText(f: string, text: string, overwrite = true) {
  mkdirSync(path.dirname(f), { recursive: true });
  if (!overwrite && existsSync(f))
    throw new Error(`${path.basename(f)} already exists; pass --force to replace it`);
  writeFileSync(f, text);
}
const readQueries = (): GoldQuery[] =>
  readJsonl<unknown>(file('queries.jsonl')).map((q) => goldQuerySchema.parse(q));
const readPool = (): PoolEntry[] => readJsonl<PoolEntry>(file('pool.jsonl'));

/** Validate a task gold file: every line parses and its ID belongs to a query of the right task. */
function checkTaskGold(
  queries: GoldQuery[],
  name: string,
  task: GoldQuery['task'],
  schema: ZodType,
): string[] {
  const f = file(name);
  const want = queries.filter((q) => q.task === task);
  if (want.length === 0) return [];
  if (!existsSync(f)) return [`${name}: missing (${want.length} ${task} queries need gold)`];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [i, row] of readJsonl<{ id?: string }>(f).entries()) {
    const r = schema.safeParse(row);
    if (!r.success)
      problems.push(`${name} line ${i + 1}: ${r.error.issues[0]?.message ?? 'invalid'}`);
    else if (!want.some((q) => q.id === row.id))
      problems.push(`${name} line ${i + 1}: no ${task} query with ID ${row.id}`);
    else seen.add(row.id!);
  }
  for (const q of want) if (!seen.has(q.id)) problems.push(`${name}: no gold for query ${q.id}`);
  return problems;
}

function checkAll(queries: GoldQuery[]) {
  const problems = [
    ...checkComposition(queries, PLAN_35_TARGETS),
    ...checkTaskGold(queries, 'extraction-gold.jsonl', 'extraction', extractionGoldSchema),
    ...checkTaskGold(
      queries,
      'recommendation-gold.jsonl',
      'recommendation',
      recommendationGoldSchema,
    ),
  ];
  const leaks = checkLeakage({ queries, repoTexts: scanRepoTexts(repoRoot) });
  return { problems, leaks };
}

/**
 * Draft the facts each answerable dev question's answer should contain, from the passages labelled relevant.
 * One call per question and phone, resumable, reserved from the `nightly` call budget.
 */
async function cmdNuggets() {
  const name = (opt('judge') ?? 'nim') as JudgeName;
  if (!(name in JUDGES)) throw new Error('Pass --judge=groq or --judge=nim');
  const queries = new Map(
    readQueries()
      .filter((q) => q.task === 'qa' && q.split === 'dev' && q.answerability === 'answerable')
      .map((q) => [q.id, q]),
  );
  const { items } = judged(true);
  const pool = new Map(readPool().map((e) => [`${e.queryId}|${e.key}`, e]));
  const relevant = new Map<string, { grade: number; text: string }[]>();
  for (const item of items) {
    const entry = pool.get(item.key);
    if (!entry || !queries.has(entry.queryId)) continue;
    const grade = Math.max(...Object.values(item.llm));
    if (grade < 2) continue;
    const unit = `${entry.queryId}|${entry.phoneSlug}`;
    relevant.set(unit, [...(relevant.get(unit) ?? []), { grade, text: entry.text }]);
  }
  const done = new Set(
    readJsonl<NuggetRecord>(file('nuggets.jsonl')).map((n) => `${n.queryId}|${n.phoneSlug}`),
  );
  const todo = [...relevant].filter(([unit]) => !done.has(unit)).slice(0, num('limit', Infinity));
  out(`${done.size} questions already have facts; ${todo.length} to draft with ${name}`);
  const budget = new CallBudget(ledgerPath(store()));
  const judge = judgeClient(name);
  const pacer = new RequestPacer(JUDGES[name].rpm, JUDGES[name].tpm, Date.now, sleep);
  let written = 0;
  let streak = 0;
  for (const [unit, passages] of todo) {
    const [queryId, phoneSlug] = unit.split('|') as [string, string];
    const best = passages.sort((a, b) => b.grade - a.grade).slice(0, 6);
    const prompt = buildNuggetPrompt(
      queries.get(queryId)!.text,
      best.map((p) => p.text.slice(0, 1200)),
    );
    await pacer.wait(Math.ceil((prompt.system.length + prompt.user.length) / 4));
    budget.reserve('nightly');
    let nuggets: string[] | null = null;
    try {
      nuggets = parseNuggets(await judge.complete(prompt));
    } catch (e) {
      out(`  ${unit}: ${(e as Error).message}`);
      if (e instanceof JudgeRateLimitError && e.daily) break;
    }
    streak = nuggets ? 0 : streak + 1;
    if (streak >= 5) {
      out('Stopped after 5 failures in a row. Run the same command again later.');
      break;
    }
    if (!nuggets) continue;
    const record: NuggetRecord = { queryId, phoneSlug, judge: name, model: judge.model, nuggets };
    appendJsonLine(file('nuggets.jsonl'), record);
    written += 1;
    if (written % 20 === 0) out(`  ${written}/${todo.length}`);
  }
  checkpoint('chore: nugget drafts');
  out(`Drafted facts for ${written} questions into ${file('nuggets.jsonl')}`);
}

async function cmdPool() {
  const queries = readQueries().filter((q) => q.task === 'qa' && q.phones.length > 0);
  const limit = num('limit', queries.length);
  const [{ getPostgres }, { getLlm }, { logger }, retrieval, { env }] = await Promise.all([
    import('@/services/db/client'),
    import('@/services/llm'),
    import('@/services/logger'),
    import('@/services/retrieval'),
    import('@/env'),
  ]);
  const sql = getPostgres();
  const provider = getLlm();
  // Vector and hybrid search both embed the query: cache it, pace the calls and ride out short failures.
  const embedPacer = new RequestPacer(num('embed-rpm', 60), Infinity, Date.now, sleep);
  const embedded = new Map<string, ReturnType<typeof provider.embed>>();
  const embed: typeof provider.embed = (texts, model, usage, options) => {
    const key = JSON.stringify([texts, model, options]);
    let hit = embedded.get(key);
    if (!hit) {
      hit = (async () => {
        for (let attempt = 1; ; attempt += 1) {
          await embedPacer.wait(1);
          try {
            return await provider.embed(texts, model, usage, options);
          } catch (e) {
            if (attempt >= 3) throw e;
            out(`embedding failed (attempt ${attempt}), waiting 60 s`);
            await sleep(60_000);
          }
        }
      })();
      hit.catch(() => embedded.delete(key));
      embedded.set(key, hit);
    }
    return hit;
  };
  const llm: typeof provider = Object.assign(Object.create(provider) as typeof provider, { embed });
  const log = logger.child({ component: 'eval-gold-pool' });
  const vector = new retrieval.VectorSearch({ sql, log }, { withEmbeddings: false });
  const fts = new retrieval.FtsSearch({ sql, log });
  const hybrid = new retrieval.HybridRetriever({
    vector,
    fts,
    llm,
    log,
    sql,
    embeddingModel: env.LLM_EMBEDDING_MODEL,
  });
  const toPool = (
    cs: readonly {
      chunkId: string;
      sourceId: string;
      text: string;
      metadata?: Readonly<Record<string, unknown>>;
    }[],
  ): PoolChunk[] => cs.map((c) => ({ chunkId: c.chunkId, sourceId: c.sourceId, text: c.text }));
  const hashes = new Map<string, string | null>();
  const withHashes = async (cs: PoolChunk[]): Promise<PoolChunk[]> => {
    const need = cs.filter((c) => !hashes.has(c.chunkId)).map((c) => c.chunkId);
    if (need.length > 0) {
      const rows = await sql<
        { id: string; content_hash: string | null }[]
      >`select id, content_hash from chunks where id in ${sql(need)}`;
      for (const r of rows) hashes.set(r.id, r.content_hash);
    }
    return cs.map((c) => ({ ...c, contentHash: hashes.get(c.chunkId) ?? null }));
  };
  // Hybrid search swallows a failed retriever. A pool built that way would look complete, so fail instead.
  const hybridChunks = async (q: string, p: string, k: number, rerank: 'off' | 'llm') => {
    const r = await hybrid.search({
      phoneId: p,
      query: q,
      options: { targetResults: k, rerank },
    });
    const failed = r.debug.vector.error ?? r.debug.fts.error;
    if (failed) throw new Error(`hybrid search degraded: ${failed}`);
    return withHashes(toPool(r.chunks));
  };
  const systems: PoolSystem[] = [
    {
      name: 'vector',
      search: async (q, p, k) => {
        const e = await llm.embed(
          [q],
          env.LLM_EMBEDDING_MODEL,
          { area: 'Eval', feature: 'Gold pooling', source: 'eval-gold' },
          { taskType: 'RETRIEVAL_QUERY' },
        );
        return withHashes(
          toPool(await vector.search({ phoneId: p, query: q, k, queryEmbedding: e.embeddings[0] })),
        );
      },
    },
    {
      name: 'fts',
      search: async (q, p, k) => withHashes(toPool(await fts.search({ phoneId: p, query: q, k }))),
    },
    { name: 'hybrid', search: (q, p, k) => hybridChunks(q, p, k, 'off') },
  ];
  if (flag('with-rerank'))
    systems.push({ name: 'hybrid-rerank', search: (q, p, k) => hybridChunks(q, p, k, 'llm') });
  const sampler: RandomChunkSampler = {
    async sample(phoneId, n, exclude) {
      const rows = await sql<
        { id: string; source_id: string; text: string; content_hash: string | null }[]
      >`
        select id, source_id, text, content_hash from chunks where phone_id = ${phoneId} and status = 'active' order by random() limit ${n * 4}`;
      const { chunkKey } = await import('@/services/eval/gold/pooling');
      return rows
        .map((r) => ({
          chunkId: r.id,
          sourceId: r.source_id,
          text: r.text,
          contentHash: r.content_hash,
        }))
        .filter((c) => !exclude.has(chunkKey(c)))
        .slice(0, n);
    },
  };
  const entries = readPool();
  const existing = new Set(entries.map((e) => `${e.queryId}|${e.phoneSlug}`));
  const total = queries.slice(0, limit).reduce((n, q) => n + q.phones.length, 0);
  let done = 0;
  try {
    for (const q of queries.slice(0, limit)) {
      for (const slug of q.phones) {
        if (existing.has(`${q.id}|${slug}`)) continue;
        const [phone] = await sql<{ id: string }[]>`select id from phones where slug = ${slug}`;
        if (!phone) {
          out(`skip ${q.id}: phone "${slug}" not in the database`);
          continue;
        }
        const pool = await buildPool({
          queryId: q.id,
          query: q.text,
          phoneId: phone.id,
          phoneSlug: slug,
          systems,
          sampler,
          topK: num('top-k', 20),
          randomExtra: num('random', 5),
        });
        // Saved pair by pair, in one atomic step, so a pair is never half written.
        entries.push(...pool);
        writeAtomic(file('pool.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
        done += 1;
        if (done % 20 === 0) {
          checkpoint(`chore: pool checkpoint (${entries.length} entries)`);
          out(`pooled ${existing.size + done} of ${total} pairs`);
        }
      }
    }
  } finally {
    if (done > 0) checkpoint(`chore: pool checkpoint (${entries.length} entries)`);
    out(`Pooled ${done} query-phone pairs. Pool now has ${JSON.stringify(poolStats(entries))}`);
    await sql.end({ timeout: 5 });
  }
}

async function cmdLabel() {
  const name = opt('judge') as JudgeName | undefined;
  if (!name || !(name in JUDGES)) throw new Error('Pass --judge=groq or --judge=nim');
  const queries = new Map(readQueries().map((q) => [q.id, q]));
  const pool = readPool();
  const size = num('batch', name === 'groq' ? 6 : 10);
  const groups = new Map<string, PoolEntry[]>();
  for (const e of pool)
    groups.set(`${e.queryId}|${e.phoneSlug}`, [
      ...(groups.get(`${e.queryId}|${e.phoneSlug}`) ?? []),
      e,
    ]);
  const batches: Batch[] = [];
  for (const [, entries] of groups) {
    const q = queries.get(entries[0]!.queryId);
    if (!q) continue;
    for (let i = 0; i < entries.length; i += size)
      batches.push({
        queryId: q.id,
        query: q.text,
        passages: entries.slice(i, i + size).map((e) => ({ key: e.key, text: e.text })),
      });
  }
  const pools = {
    ...DEFAULT_POOLS,
    'wp10-oneoff': {
      ...DEFAULT_POOLS['wp10-oneoff']!,
      ...(opt('daily-cap') ? { dailyCap: Number(opt('daily-cap')) } : {}),
    },
  };
  const budget = new CallBudget(ledgerPath(store()), pools);
  const j = JUDGES[name];
  const rpm = num('rpm', j.rpm);
  out(
    `${name}: ${batches.length} batches, ${rpm} requests per minute, budget remaining ${budget.remaining('wp10-oneoff')}`,
  );
  const callLog = file(`calls-${name}.jsonl`);
  mkdirSync(path.dirname(callLog), { recursive: true });
  let t = Date.now();
  // Workers label disjoint shares of the batches in one process, so one call budget and one pacer serve them all.
  const workers = Math.max(1, num('concurrency', 1));
  const judge = judgeClient(name, (call) => appendJsonLine(callLog, call));
  const pacer = new RequestPacer(rpm, j.tpm, Date.now, sleep);
  let written = 0;
  let results;
  try {
    results = await Promise.all(
      Array.from({ length: workers }, (_, w) =>
        labelBatches({
          judge,
          budget,
          pool: 'wp10-oneoff',
          ledgerFile: file(`labels-${name}.jsonl`),
          batches: batches.filter((_batch, i) => i % workers === w),
          maxCalls: opt('max-calls') ? Number(opt('max-calls')) : undefined,
          onBatch: () => {
            written += 1;
            if (written % 25 === 0) {
              checkpoint(`chore: ${name} label checkpoint`);
              out(`${name}: ${written} batches labeled this run`);
            }
          },
          pacer,
        }),
      ),
    );
  } finally {
    checkpoint(`chore: ${name} label checkpoint`);
  }
  const sum = (k: 'batchesDone' | 'batchesSkipped' | 'batchesFailed' | 'callsUsed') =>
    results.reduce((n, r) => n + r[k], 0);
  const reasons = [...new Set(results.map((r) => r.stoppedBecause))].join(', ');
  t = Date.now() - t;
  out(
    `Stopped: ${reasons}. Done ${sum('batchesDone')}, skipped ${sum('batchesSkipped')}, failed ${sum('batchesFailed')}, calls ${sum('callsUsed')}, ${Math.round(t / 1000)} s. Rerun the same command to resume.`,
  );
}

function judged(anyJudge = false): {
  items: JudgedItem[];
  judges: string[];
  grades: Map<string, Record<string, number>>;
} {
  const pool = new Map(readPool().map((e) => [`${e.queryId}|${e.key}`, e]));
  const queries = new Map(readQueries().map((q) => [q.id, q]));
  const grades = new Map<string, Record<string, number>>();
  const judges: string[] = [];
  for (const name of Object.keys(JUDGES)) {
    const recs = readLedger(file(`labels-${name}.jsonl`));
    if (recs.length > 0) judges.push(name);
    for (const rec of recs)
      rec.order.forEach((k, i) =>
        grades.set(`${rec.queryId}|${k}`, {
          ...(grades.get(`${rec.queryId}|${k}`) ?? {}),
          [name]: rec.grades[i]!,
        }),
      );
  }
  const items: JudgedItem[] = [];
  for (const [id, llm] of grades) {
    const p = pool.get(id);
    const q = p && queries.get(p.queryId);
    if (p && q && (anyJudge || Object.keys(llm).length === judges.length))
      items.push({ key: id, query: q.text, passage: p.text, llm });
  }
  return { items, judges, grades };
}

function cmdReviewBuild() {
  const anyJudge = flag('any-judge');
  const { items, judges } = judged(anyJudge);
  if (items.length === 0)
    throw new Error(
      anyJudge
        ? 'No labeled items yet. Run `label` first.'
        : 'No items judged by every judge yet. Run `label` for both judges first.',
    );
  const pooled = new Set(readPool().map((e) => `${e.queryId}|${e.key}`)).size;
  const complete = judges.length === Object.keys(JUDGES).length && items.length === pooled;
  if (anyJudge && items.length < pooled)
    out(
      `warning: ${pooled - items.length} pooled passages have no grade from any judge, so the random part is not a draw from the whole pool.`,
    );
  if (!anyJudge && !complete && !flag('partial'))
    throw new Error(
      `Only ${items.length} of ${pooled} pooled passages are labeled by ${Object.keys(JUDGES).join(' and ')}. ` +
        'Finish `label` first, or pass --any-judge (sample from everything one judge has graded).',
    );
  const size = num('size', 0);
  const sample = selectAdjudicationSample(items, {
    fraction: size > 0 ? Math.min(1, size / items.length) : num('fraction', 0.22),
    seed: num('seed', 1),
  });
  writeText(file('review/sample.json'), JSON.stringify(sample, null, 2) + '\n', flag('force'));
  writeText(
    file('review/review.html'),
    buildBlindReviewHtml(sample, num('seed', 1)),
    flag('force'),
  );
  out(
    `Sample of ${sample.length} of ${items.length} items (${sample.filter((s) => s.stratum === 'random').length} random). Open ${file('review/review.html')}, grade, then download human-grades.json.`,
  );
}

function cmdReviewReport() {
  const gradesFile = opt('grades');
  if (!gradesFile) throw new Error('Pass --grades=<path to human-grades.json>');
  const sample = withLatestGrades(
    JSON.parse(readFileSync(file('review/sample.json'), 'utf8')) as SampledItem[],
    judged(true).grades,
  );
  const human = parseHumanLabels(JSON.parse(readFileSync(gradesFile, 'utf8')), sample);
  writeText(file('review/human.json'), JSON.stringify(human.labels, null, 2) + '\n');
  const r = adjudicationReport(sample, human.labels, { seed: 1 });
  out(
    `Graded ${Object.keys(human.labels).length} of ${sample.length} (${human.missingKeys.length} missing, ${human.unknownKeys.length} unknown).`,
  );
  out(
    `Random stratum n=${r.nRandom}. Weighted kappa: ${r.kappa ? `${r.kappa.value.toFixed(3)} (95% ${r.kappa.ci95[0].toFixed(3)} to ${r.kappa.ci95[1].toFixed(3)})` : 'not defined'}. Accepted (>= 0.6): ${r.accepted}.`,
  );
  out(
    `Exact agreement ${r.exactAgreementRandom ?? 'n/a'}; per judge kappa ${JSON.stringify(r.perJudge)}; big misses ${r.bigMissShare ?? 'n/a'}`,
  );
  const recs = Object.keys(JUDGES).flatMap((n) => readLedger(file(`labels-${n}.jsonl`)));
  const pb = positionBias(recs);
  out(
    `Position bias (first third vs last third mean grade): ${pb ? `${pb.first.toFixed(2)} vs ${pb.last.toFixed(2)} over ${pb.n} grades` : 'n/a'}`,
  );
  const passageLen = new Map(readPool().map((e) => [`${e.queryId}|${e.key}`, e.text.length]));
  const pts = recs.flatMap((rec) =>
    rec.order.map((k, i) => ({
      grade: rec.grades[i]!,
      chars: passageLen.get(`${rec.queryId}|${k}`) ?? 0,
    })),
  );
  const lb = lengthBias(pts);
  out(
    `Length bias (correlation of grade with passage length): ${lb === null ? 'n/a' : lb.toFixed(2)}`,
  );
  if (flag('record') && r.kappa) {
    const budget = new CallBudget(ledgerPath(store()));
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'gold-agreement',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: sha256(
        readFileSync(file('pool.jsonl'), 'utf8') + readFileSync(file('queries.jsonl'), 'utf8'),
      ),
      split: 'all',
      n: r.nRandom,
      metrics: {
        'weighted-kappa': { value: r.kappa.value, ci95: r.kappa.ci95 },
        'exact-agreement': {
          value: r.exactAgreementRandom!,
          ci95: wilsonInterval(Math.round(r.exactAgreementRandom! * r.nRandom), r.nRandom),
        },
      },
      models: Object.fromEntries(Object.entries(JUDGES).map(([k, v]) => [`judge-${k}`, v.model])),
      promptHashes: { judge: promptHash().slice(0, 32) },
      llmCalls: { 'wp10-oneoff': budget.used('wp10-oneoff') },
      timestamp: new Date().toISOString(),
    });
    out(
      `Wrote eval-runs/${rec.runId}.json (counts and metrics only). Reference it as [run:${rec.runId}].`,
    );
  }
}

function cmdReviewSecond() {
  const sample = JSON.parse(readFileSync(file('review/sample.json'), 'utf8')) as SampledItem[];
  const human = JSON.parse(readFileSync(file('review/human.json'), 'utf8')) as Record<
    string,
    number
  >;
  const adjudicated = sample.filter((s) => s.stratum === 'random' && s.key in human);
  const pick = selectAdjudicationSample(adjudicated, {
    fraction: Math.min(1, num('count', 45) / Math.max(1, adjudicated.length)),
    randomShare: 1,
    seed: 2,
  });
  writeText(file('review/sample-second.json'), JSON.stringify(pick, null, 2) + '\n', flag('force'));
  writeText(file('review/review-second.html'), buildBlindReviewHtml(pick, 2), flag('force'));
  out(
    `Second-rater page for ${pick.length} items: ${file('review/review-second.html')}. Give it to a different person.`,
  );
}

function cmdReportSecond() {
  const g = opt('grades');
  if (!g) throw new Error('Pass --grades=<second rater json>');
  const pick = JSON.parse(readFileSync(file('review/sample-second.json'), 'utf8')) as SampledItem[];
  const second = parseHumanLabels(JSON.parse(readFileSync(g, 'utf8')), pick).labels;
  const first = JSON.parse(readFileSync(file('review/human.json'), 'utf8')) as Record<
    string,
    number
  >;
  const pairs: Pair[] = Object.keys(second).map((k) => ({ a: first[k]!, b: second[k]! }));
  const r = bootstrapKappa(pairs, { seed: 3 });
  out(
    `Human-human weighted kappa on ${pairs.length} items: ${r ? `${r.value.toFixed(3)} (95% ${r.ci95[0].toFixed(3)} to ${r.ci95[1].toFixed(3)})` : 'not defined'}. This is the ceiling to compare the LLM labels against.`,
  );
}

/** Write the public `dev` split of a stored dataset version to the private store, for the owner to review. */
async function cmdPublish() {
  const version = opt('version');
  if (!version) throw new Error('Pass --version=<a built gold-v3 version>');
  const dataset = path.join(store(), 'datasets', 'gold-v3', version);
  const read = <T>(name: string) => readJsonl<T>(path.join(dataset, name));
  const queries = read<unknown>('queries.jsonl').map((q) => goldQuerySchema.parse(q));
  if (queries.length === 0) throw new Error(`No dataset at ${dataset}`);
  const leaks = checkLeakage({ queries, repoTexts: scanRepoTexts(repoRoot) });
  if (leaks.length > 0)
    throw new Error('Test questions have leaked; run `pnpm eval:gold leakage` first.');
  const pool = read<PoolEntry>('pool.jsonl');
  const [{ getDb }, { sources }, { inArray }] = await Promise.all([
    import('@/services/db/client'),
    import('@/services/db/schema'),
    import('drizzle-orm'),
  ]);
  const ids = [...new Set(pool.map((e) => e.sourceId))];
  const rows = await getDb()
    .select({ id: sources.id, url: sources.url, type: sources.type })
    .from(sources)
    .where(inArray(sources.id, ids));
  const benchmark = buildPublicBenchmark({
    queries,
    pool,
    qrels: read<Qrel>('qrels.jsonl'),
    sources: new Map(rows.map((r) => [r.id, { url: r.url, type: r.type }])),
    excerptWords: num('excerpt-words', DEFAULT_EXCERPT_WORDS),
  });
  const dir = path.join(store(), 'publish', `recsy-phoneqa-${version}`);
  const jsonl = (items: readonly unknown[]) =>
    items.map((i) => JSON.stringify(i)).join('\n') + '\n';
  writeText(path.join(dir, 'queries.jsonl'), jsonl(benchmark.queries));
  writeText(path.join(dir, 'passages.jsonl'), jsonl(benchmark.passages));
  writeText(path.join(dir, 'qrels.jsonl'), jsonl(benchmark.qrels));
  writeText(path.join(dir, 'README.md'), benchmarkReadme(benchmark));
  out(JSON.stringify(benchmark.withheld));
  out(`Written to ${dir}. Read it before copying it anywhere public.`);
}

function cmdBuild() {
  const version = opt('version');
  if (!version) throw new Error('Pass --version=<e.g. 3.0.0>');
  const queries = readQueries();
  const { problems, leaks } = checkAll(queries);
  if ((problems.length > 0 || leaks.length > 0) && !flag('force')) {
    out(
      problems
        .concat(leaks.map((l) => `leak ${l.queryId} ${l.where} ${l.ref} ${l.kind}`))
        .join('\n'),
    );
    throw new Error('The query set has problems; fix them or pass --force');
  }
  const ledgers = Object.keys(JUDGES).flatMap((n) => readLedger(file(`labels-${n}.jsonl`)));
  const humanFile = file('review/human.json');
  const human = existsSync(humanFile)
    ? Object.entries(JSON.parse(readFileSync(humanFile, 'utf8')) as Record<string, number>).map(
        ([id, grade]) => {
          const [queryId, ...rest] = id.split('|');
          return { queryId: queryId!, key: rest.join('|'), grade };
        },
      )
    : [];
  const qrels = resolveFinalLabels(ledgers, human);
  const summary = labelSummary(qrels);
  const m = writeDatasetVersion(store(), {
    name: 'gold-v3',
    version,
    files: [
      { path: 'queries.jsonl', content: queries.map((q) => JSON.stringify(q)).join('\n') + '\n' },
      { path: 'pool.jsonl', content: readFileSync(file('pool.jsonl'), 'utf8') },
      ...['extraction-gold.jsonl', 'recommendation-gold.jsonl']
        .filter((n) => existsSync(file(n)))
        .map((n) => ({ path: n, content: readFileSync(file(n), 'utf8') })),
      { path: 'qrels.jsonl', content: toQrelsJsonl(qrels) },
    ],
    metadata: {
      summary,
      judges: Object.fromEntries(Object.entries(JUDGES).map(([k, v]) => [k, v.model])),
      promptHash: promptHash(),
    },
  });
  out(`Wrote gold-v3@${version} (hash ${m.datasetHash.slice(0, 12)}). ${JSON.stringify(summary)}`);
}

function cmdStatus() {
  const q = existsSync(file('queries.jsonl')) ? readQueries() : [];
  out(
    `queries: ${q.length} (${JSON.stringify(Object.fromEntries((['qa', 'extraction', 'recommendation'] as const).map((t) => [t, q.filter((x) => x.task === t).length])))})`,
  );
  out(`pool entries: ${readPool().length}`);
  for (const n of Object.keys(JUDGES))
    out(`labeled batches ${n}: ${readLedger(file(`labels-${n}.jsonl`)).length}`);
  const b = new CallBudget(ledgerPath(store()));
  out(`wp10-oneoff budget: used ${b.used('wp10-oneoff')} of ${DEFAULT_POOLS['wp10-oneoff']!.cap}`);
  out(
    `human grades: ${existsSync(file('review/human.json')) ? Object.keys(JSON.parse(readFileSync(file('review/human.json'), 'utf8'))).length : 0}`,
  );
}

/** Check the setup before a long run. Prints presence and counts only, never a key or a connection string. */
async function cmdPreflight() {
  const ok = (good: boolean, msg: string) => out(`${good ? 'ok  ' : 'FAIL'} ${msg}`);
  let dir = '';
  try {
    dir = store();
    ok(true, 'EVAL_PRIVATE_DIR is set and outside the repo');
  } catch (e) {
    ok(false, `EVAL_PRIVATE_DIR: ${(e as Error).message}`);
    process.exitCode = 1;
    return;
  }
  ok(existsSync(file('queries.jsonl')), `queries.jsonl in ${path.join(dir, 'work', 'wp10')}`);
  for (const [name, j] of Object.entries(JUDGES)) {
    ok(Boolean(process.env[j.envKey]?.trim()), `${j.envKey} present (judge ${name})`);
  }
  if (existsSync(file('queries.jsonl'))) {
    const { problems, leaks } = checkAll(readQueries());
    ok(
      problems.length + leaks.length === 0,
      `query set checks (${problems.length + leaks.length} problems)`,
    );
  }
  try {
    const { getPostgres } = await import('@/services/db/client');
    const sql = getPostgres();
    const slugs = [...new Set(readQueries().flatMap((q) => q.phones))];
    const rows = await sql<{ slug: string; n: number }[]>`
      select p.slug, count(c.id)::int as n from phones p
      left join chunks c on c.phone_id = p.id and c.status = 'active'
      where p.slug in ${sql(slugs)} group by p.slug`;
    ok(true, 'database reachable');
    const have = new Map(rows.map((r) => [r.slug, r.n]));
    for (const s of slugs) ok((have.get(s) ?? 0) > 0, `${s}: ${have.get(s) ?? 0} active chunks`);
    await sql.end({ timeout: 2 });
  } catch (e) {
    ok(false, `database: ${(e as Error).message.slice(0, 120)}`);
    process.exitCode = 1;
  }
}

async function main() {
  const [cmd, sub] = args.filter((a) => !a.startsWith('--'));
  switch (`${cmd ?? ''} ${sub ?? ''}`.trim()) {
    case 'status':
      return cmdStatus();
    case 'preflight':
      return cmdPreflight();
    case 'queries check': {
      const { problems, leaks } = checkAll(readQueries());
      out(
        problems.length + leaks.length === 0
          ? 'Query set passes all checks.'
          : [
              ...problems,
              ...leaks.map((l) => `leak ${l.queryId} ${l.where} ${l.ref} ${l.kind}`),
            ].join('\n'),
      );
      if (problems.length + leaks.length > 0) process.exitCode = 1;
      return;
    }
    case 'leakage': {
      const leaks = checkLeakage({ queries: readQueries(), repoTexts: scanRepoTexts(repoRoot) });
      out(
        leaks.length === 0
          ? 'No leakage found.'
          : leaks.map((l) => `${l.queryId} ${l.where} ${l.ref} ${l.kind}`).join('\n'),
      );
      if (leaks.length > 0) process.exitCode = 1;
      return;
    }
    case 'nuggets':
      return cmdNuggets();
    case 'pool':
      return cmdPool();
    case 'label':
      return cmdLabel();
    case 'review build':
      return cmdReviewBuild();
    case 'review report':
      return cmdReviewReport();
    case 'review second':
      return cmdReviewSecond();
    case 'review report-second':
      return cmdReportSecond();
    case 'build':
      return cmdBuild();
    case 'publish':
      return cmdPublish();
    default:
      out(
        'Usage: pnpm eval:gold <status | queries check | leakage | pool | label --judge=groq|nim | review build | review report --grades=F | review second | review report-second --grades=F | build --version=V | publish --version=V> [flags]\nFlags: --limit --top-k --random --with-rerank --embed-rpm (pool); --batch --max-calls --daily-cap --rpm --concurrency (label); --fraction --size --seed --force --partial --any-judge (review build); --record (review report); --count (review second); --excerpt-words (publish).',
      );
      process.exitCode = cmd ? 1 : 0;
  }
}

main().catch((e) => {
  process.stderr.write(`[eval:gold] ${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
