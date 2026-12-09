#!/usr/bin/env tsx
/**
 * Answer-quality harness on the production streaming path (Plan 35 WP-12).
 *
 * Contents: `generate` and `report`. Run `pnpm eval:answers` with no arguments for usage.
 *
 * Notes: `generate` calls `runPhoneQnaStream` (the entry point `/api/ask` uses) for each single-phone QA query of the
 * gold set, with the chat cache switched off so every answer is fresh, and stores what the user was shown plus the
 * retrieved passages in `$EVAL_PRIVATE_DIR/work/wp12/<name>/answers.jsonl` (private: it holds answer text). It paces
 * Gemini calls (`--rpm`, default 4, under the measured free-tier limit of 5 per minute per model), resumes where it
 * stopped, retries answers that errored, and stops after 5 errors in a row (usually quota). `report` is offline and
 * free: it computes the deterministic measures (abstention precision and recall, false-abstain rate, phantom
 * citations, numeric support, citation coverage, time to first token) and, with `--record`, writes the public run
 * record. Citation support by a judge is a separate step and is not measured here. Multi-phone queries are skipped
 * because the production path answers about one phone. The test split needs `--final`. A script, not `src/`, so it
 * reads `process.env` directly. Needs the eval database and a Gemini key from `.env.local`.
 *
 * Used by: `pnpm eval:answers`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  analyzeAnswer,
  summarizeAnswers,
  type Proportion,
} from '@/services/eval/answers/answer-metrics';
import { collectAnswer, type AnswerRecord } from '@/services/eval/answers/collect';
import { RequestPacer } from '@/services/eval/gold/judge';
import { goldQuerySchema } from '@/services/eval/gold/query-set';
import { resolveStoreDir, sha256 } from '@/services/eval/private-store/store';
import { writeRunRecord } from '@/services/eval/run-record';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);

const queriesFile = () => path.join(store(), 'work', 'wp10', 'queries.jsonl');
const runDir = (name: string) => path.join(store(), 'work', 'wp12', name);

function jsonl<T>(f: string): T[] {
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function loadQueries(split: string) {
  return jsonl<unknown>(queriesFile())
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'qa' && q.split === split && q.phones.length === 1);
}

function nameArg(): string {
  const name = opt('name');
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('Pass --name=<lowercase-label>');
  return name;
}

function splitArg(): string {
  const split = opt('split') ?? 'dev';
  if (split !== 'dev' && split !== 'test') throw new Error('--split must be dev or test');
  if (split === 'test' && !flag('final'))
    throw new Error('The test split is for final reporting only. Add --final if this is that run.');
  return split;
}

async function cmdGenerate() {
  const name = nameArg();
  const split = splitArg();
  const rpm = Number(opt('rpm') ?? 4);
  const limit = Number(opt('limit') ?? Infinity);
  const file = path.join(runDir(name), 'answers.jsonl');
  mkdirSync(runDir(name), { recursive: true });
  const done = new Set(
    jsonl<AnswerRecord>(file)
      .filter((r) => r.error === null)
      .map((r) => r.queryId),
  );
  const todo = loadQueries(split)
    .filter((q) => !done.has(q.id))
    .slice(0, limit);
  out(
    `${done.size} answers already stored; ${todo.length} to generate (split ${split}, ${rpm} per minute)`,
  );

  const [
    { getPostgres },
    { getLlm },
    { logger },
    { createHybridRetriever },
    { runPhoneQnaStream },
  ] = await Promise.all([
    import('@/services/db/client'),
    import('@/services/llm'),
    import('@/services/logger'),
    import('@/services/retrieval/factory'),
    import('@/services/chat/answer-stream'),
  ]);
  const sql = getPostgres();
  // Same provider, chat cache off: every answer is generated, none replayed.
  const base = getLlm();
  const llm = new Proxy(base, {
    get(t, p) {
      if (p === 'lookupChat' || p === 'storeChat') return undefined;
      const v = Reflect.get(t, p, t) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  const retriever = createHybridRetriever({ llm: base });
  const log = logger.child({ component: 'eval-answers' });
  const pacer = new RequestPacer(
    rpm,
    Number.MAX_SAFE_INTEGER,
    Date.now,
    (ms) => new Promise((r) => setTimeout(r, ms)),
  );

  let streak = 0;
  let n = 0;
  for (const q of todo) {
    const slug = q.phones[0]!;
    const [phone] = await sql<
      { id: string; brand: string; model: string }[]
    >`select id, brand, model from phones where slug = ${slug}`;
    if (!phone) {
      out(`skip ${q.id}: phone "${slug}" not in the database`);
      continue;
    }
    await pacer.wait(0);
    const rec = await collectAnswer(
      { queryId: q.id, phoneSlug: slug },
      runPhoneQnaStream({
        phoneId: phone.id,
        query: q.text,
        retriever,
        llm,
        log,
        phoneMeta: { brand: phone.brand, model: phone.model },
      }),
    );
    appendFileSync(file, JSON.stringify(rec) + '\n');
    n += 1;
    streak = rec.error ? streak + 1 : 0;
    if (rec.error) out(`  ${q.id}: ${rec.error}`);
    if (n % 10 === 0) out(`  ${n}/${todo.length}`);
    if (streak >= 5) {
      out(
        'Stopped after 5 errors in a row (probably quota). Run the same command again later to resume.',
      );
      break;
    }
  }
  await sql.end({ timeout: 2 });
  out(`Generated ${n} answers into ${file}`);
}

const fmtP = (p: Proportion) =>
  p.value === null
    ? 'n/a (no cases)'
    : `${p.value.toFixed(3)}  [${p.ci95![0].toFixed(3)}, ${p.ci95![1].toFixed(3)}]  ${p.successes}/${p.n}`;

function cmdReport() {
  const name = nameArg();
  const split = splitArg();
  const queries = new Map(loadQueries(split).map((q) => [q.id, q]));
  // The latest record per query wins, so a rerun that fixed an error replaces it.
  const latest = new Map<string, AnswerRecord>();
  for (const r of jsonl<AnswerRecord>(path.join(runDir(name), 'answers.jsonl')))
    latest.set(r.queryId, r);
  const records = [...latest.values()].filter((r) => queries.has(r.queryId));
  if (records.length === 0)
    throw new Error(`No stored answers for "${name}" on the ${split} split.`);
  const summary = summarizeAnswers(
    records.map(analyzeAnswer),
    new Map([...queries].map(([id, q]) => [id, q.answerability])),
  );
  out(`${summary.answers} answers (${summary.errors} errored, left out of the rates)`);
  out(`abstention precision   ${fmtP(summary.abstentionPrecision)}`);
  out(`abstention recall      ${fmtP(summary.abstentionRecall)}`);
  out(`false-abstain rate     ${fmtP(summary.falseAbstainRate)}`);
  out(`adversarial declined   ${fmtP(summary.adversarialDeclineRate)}`);
  out(`phantom citation       ${fmtP(summary.phantomCitationAnswers)}  (answers with one)`);
  out(`unsupported numbers    ${fmtP(summary.unsupportedNumberAnswers)}  (answers with one)`);
  out(`shown differs final    ${fmtP(summary.shownDiffersFromFinal)}`);
  if (summary.citationCoverage)
    out(
      `citation coverage      ${summary.citationCoverage.mean.toFixed(3)}  [${summary.citationCoverage.ci95[0].toFixed(3)}, ${summary.citationCoverage.ci95[1].toFixed(3)}]  n=${summary.citationCoverage.n}`,
    );
  if (summary.firstDeltaMs)
    out(
      `first delta p50 ${Math.round(summary.firstDeltaMs.p50)} ms, p95 ${Math.round(summary.firstDeltaMs.p95)} ms (n=${summary.firstDeltaMs.n})`,
    );

  if (flag('record')) {
    const metrics: Record<string, { value: number; ci95: [number, number] | null }> = {};
    const add = (k: string, p: Proportion) => {
      if (p.value !== null) metrics[k] = { value: p.value, ci95: p.ci95 };
    };
    add('abstention-precision', summary.abstentionPrecision);
    add('abstention-recall', summary.abstentionRecall);
    add('false-abstain-rate', summary.falseAbstainRate);
    add('adversarial-decline-rate', summary.adversarialDeclineRate);
    add('phantom-citation-answers', summary.phantomCitationAnswers);
    add('unsupported-number-answers', summary.unsupportedNumberAnswers);
    add('shown-differs-final', summary.shownDiffersFromFinal);
    if (summary.citationCoverage)
      metrics['citation-coverage'] = {
        value: summary.citationCoverage.mean,
        ci95: summary.citationCoverage.ci95,
      };
    if (summary.firstDeltaMs) {
      metrics['first-delta-p50-ms'] = { value: summary.firstDeltaMs.p50, ci95: null };
      metrics['first-delta-p95-ms'] = { value: summary.firstDeltaMs.p95, ci95: null };
    }
    const models = [...new Set(records.map((r) => r.model).filter((m): m is string => !!m))];
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'answers-v1',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: sha256(readFileSync(queriesFile(), 'utf8')),
      split,
      n: summary.answers - summary.errors,
      metrics,
      models: Object.fromEntries(models.map((m, i) => [`generator-${i + 1}`, m])),
      timestamp: new Date().toISOString(),
    });
    out(`Run record written: eval-runs/${rec.runId}.json (cite it as [run:${rec.runId}])`);
  }
}

async function main() {
  const [cmd] = args.filter((a) => !a.startsWith('--'));
  if (cmd === 'generate') return cmdGenerate();
  if (cmd === 'report') return cmdReport();
  out(
    [
      'Usage:',
      '  pnpm eval:answers generate --name=<label> [--split=dev|test --final] [--limit=N] [--rpm=4]',
      '  pnpm eval:answers report --name=<label> [--split=dev|test --final] [--record]',
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
