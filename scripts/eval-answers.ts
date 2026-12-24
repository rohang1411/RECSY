#!/usr/bin/env tsx
/**
 * Answer-quality harness on the production streaming path (Plan 35 WP-12).
 *
 * Contents: `generate`, `judge`, `report` and `validate build|report`. Run `pnpm eval:answers` with no arguments for usage.
 *
 * Notes: `generate` calls `runPhoneQnaStream` (the entry point `/api/ask` uses) for each single-phone QA query of the
 * gold set, with the chat cache switched off so every answer is fresh, and stores what the user was shown plus the
 * retrieved passages in `$EVAL_PRIVATE_DIR/work/wp12/<name>/answers.jsonl` (private: it holds answer text). It paces
 * Gemini calls (`--rpm`, default 4, under the measured free-tier limit of 5 per minute per model), resumes where it
 * stopped, retries answers that errored, and stops after 5 errors in a row (usually quota). `report` is offline and
 * free: it computes the deterministic measures (abstention precision and recall, false-abstain rate, phantom
 * citations, numeric support, citation coverage, time to first token). `judge --judge=groq|nim` checks each answer
 * sentence against its cited passages (one call per answer, through the `nightly` call budget, cached by answer
 * and prompt, resumable); `report` then adds unsupported-sentence rate, citation precision and recall per judge.
 * `validate build` writes a blind page for the owner to grade about 100 cited sentences, and `validate report`
 * gives each judge's kappa against those grades: a judge below 0.6 is not trusted and `--record` leaves its numbers
 * out. `report --record` writes the public run record. Multi-phone queries are skipped
 * because the production path answers about one phone. The test split needs `--final`. A script, not `src/`, so it
 * reads `process.env` directly. Needs the eval database and a Gemini key from `.env.local`.
 *
 * Used by: `pnpm eval:answers`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { JUDGES, judgeClient, type JudgeName } from './lib/judges';
import {
  analyzeAnswer,
  declined as declinedAnswer,
  summarizeAnswers,
  type Proportion,
} from '@/services/eval/answers/answer-metrics';
import { collectAnswer, type AnswerRecord } from '@/services/eval/answers/collect';
import {
  buildRecallPrompt,
  parseRecall,
  summarizeRecall,
  type NuggetRecord,
  type RecallRecord,
} from '@/services/eval/gold/nuggets';
import {
  answerKey,
  answerPromptHash,
  judgeAnswers,
  prepareAnswer,
  readAnswerLedger,
} from '@/services/eval/answers/answer-judge';
import {
  buildSupportReviewHtml,
  judgeAgreement,
  sampleForValidation,
  supportCounts,
  supportSummary,
  validationReport,
  type Ratio,
} from '@/services/eval/answers/support-metrics';
import { RequestPacer } from '@/services/eval/gold/judge';
import { CallBudget, ledgerPath } from '@/services/eval/private-store/call-budget';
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
  // Spend a small allowance on the questions that matter first, for example the ones that should be declined.
  const only = opt('only')?.split(',');
  const todo = loadQueries(split)
    .filter((q) => !done.has(q.id) && (!only || only.includes(q.answerability)))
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

function latestAnswers(name: string, split: string): AnswerRecord[] {
  const queries = new Map(loadQueries(split).map((q) => [q.id, q]));
  const latest = new Map<string, AnswerRecord>();
  for (const r of jsonl<AnswerRecord>(path.join(runDir(name), 'answers.jsonl')))
    latest.set(r.queryId, r);
  return [...latest.values()].filter((r) => queries.has(r.queryId) && r.error === null);
}

const judgeLedger = (name: string, judge: string) =>
  path.join(runDir(name), `judge-${judge}.jsonl`);

function judgeNames(): JudgeName[] {
  const j = opt('judge');
  if (j !== 'groq' && j !== 'nim') throw new Error('Pass --judge=groq or --judge=nim');
  return [j];
}

async function cmdJudge() {
  const name = nameArg();
  const split = splitArg();
  const [judgeName] = judgeNames();
  const cfg = JUDGES[judgeName!];
  const answers = latestAnswers(name, split).filter((a) => !declinedAnswer(a));
  const limit = Number(opt('max-calls') ?? Infinity);
  out(`${answers.length} answers to judge with ${judgeName} (${cfg.model})`);
  const r = await judgeAnswers({
    judge: judgeClient(judgeName!),
    budget: new CallBudget(ledgerPath(store())),
    pool: opt('pool') ?? 'nightly',
    ledgerFile: judgeLedger(name, judgeName!),
    answers: answers.slice(0, limit),
    pacer: new RequestPacer(
      cfg.rpm,
      cfg.tpm,
      Date.now,
      (ms) => new Promise((res) => setTimeout(res, ms)),
    ),
  });
  out(
    `Judged ${r.judged}, cached ${r.cached}, failed ${r.failed}, calls used ${r.callsUsed}. Stopped: ${r.stoppedBecause}.`,
  );
  if (r.stoppedBecause !== 'done') out('Run the same command again to resume.');
}

/**
 * Nugget recall: how many of the drafted facts (`pnpm eval:gold nuggets`) each answer states. One call per answer,
 * cached by answer and prompt, reserved from the `nightly` budget. An answer that declined states none of them.
 */
async function cmdNuggets() {
  const name = nameArg();
  const [judgeName] = judgeNames();
  const cfg = JUDGES[judgeName!];
  const nuggetFile = path.join(store(), 'work', 'wp10', 'nuggets.jsonl');
  const facts = new Map(
    jsonl<NuggetRecord>(nuggetFile)
      .filter((n) => n.nuggets.length > 0)
      .map((n) => [`${n.queryId}|${n.phoneSlug}`, n.nuggets]),
  );
  const ledger = path.join(runDir(name), `nuggets-${judgeName}.jsonl`);
  const cached = new Map(jsonl<RecallRecord>(ledger).map((r) => [r.key, r]));
  const budget = new CallBudget(ledgerPath(store()));
  const judge = judgeClient(judgeName!);
  const pacer = new RequestPacer(
    cfg.rpm,
    cfg.tpm,
    Date.now,
    (ms) => new Promise((res) => setTimeout(res, ms)),
  );
  const records: RecallRecord[] = [];
  let failed = 0;
  for (const answer of latestAnswers(name, splitArg())) {
    const nuggets = facts.get(`${answer.queryId}|${answer.phoneSlug}`);
    if (!nuggets || answer.error) continue;
    if (declinedAnswer(answer)) {
      records.push({ key: answer.queryId, judge: judgeName!, found: nuggets.map(() => false) });
      continue;
    }
    const prompt = buildRecallPrompt(nuggets, answer.shownText);
    const key = sha256(prompt.system + prompt.user);
    let record = cached.get(key);
    if (!record) {
      await pacer.wait(Math.ceil((prompt.system.length + prompt.user.length) / 4));
      budget.reserve('nightly');
      const found = parseRecall(await judge.complete(prompt), nuggets.length);
      if (!found) {
        failed += 1;
        continue;
      }
      record = { key, judge: judgeName!, found };
      appendFileSync(ledger, JSON.stringify(record) + '\n');
    }
    records.push(record);
  }
  const r = summarizeRecall(records);
  out(`${r.answers} answers with drafted facts, ${failed} replies unreadable`);
  out(
    r.value === null
      ? 'nugget recall: n/a'
      : `nugget recall  ${r.value.toFixed(3)}  [${r.ci95![0].toFixed(3)}, ${r.ci95![1].toFixed(3)}]  ${r.found}/${r.total} (facts are model drafts, not checked by a person)`,
  );
}

const fmtR = (r: Ratio) =>
  r.value === null
    ? 'n/a (no claims)'
    : `${r.value.toFixed(3)}  [${r.ci95![0].toFixed(3)}, ${r.ci95![1].toFixed(3)}]  ${r.num}/${r.den}`;

function validationFiles(name: string) {
  const d = runDir(name);
  return {
    sample: path.join(d, 'validation-sample.json'),
    html: path.join(d, 'validation.html'),
    grades: path.join(d, 'support-grades.json'),
  };
}

/** Judges whose kappa against the owner's grades reached 0.6; none until `validate report` has grades to use. */
function trustedJudges(
  name: string,
  ledgers: Record<string, ReturnType<typeof readAnswerLedger>>,
): string[] {
  const f = validationFiles(name);
  if (!existsSync(f.grades)) return [];
  const human = JSON.parse(readFileSync(f.grades, 'utf8')) as Record<string, number>;
  return Object.entries(ledgers)
    .filter(([, rows]) => {
      const judged = new Map<string, number>();
      for (const rec of rows)
        rec.sentences.forEach((s, i) => judged.set(`${rec.key}#${i}`, s.cited));
      return validationReport(human, judged).accepted;
    })
    .map(([j]) => j);
}

function cmdValidate() {
  const name = nameArg();
  const split = splitArg();
  const sub = args.filter((a) => !a.startsWith('--'))[1];
  const f = validationFiles(name);
  if (sub === 'build') {
    const hash = answerPromptHash();
    const answers = latestAnswers(name, split)
      .filter((a) => !declinedAnswer(a))
      .map((a) => ({ key: answerKey(a, hash), prepared: prepareAnswer(a) }));
    const items = sampleForValidation(answers, Number(opt('n') ?? 100));
    mkdirSync(runDir(name), { recursive: true });
    writeFileSync(f.sample, JSON.stringify(items.map((i) => i.id)));
    writeFileSync(f.html, buildSupportReviewHtml(items));
    out(
      `Wrote ${items.length} sentences to review: ${f.html}\nOpen it in a browser, grade them, download the JSON and save it as ${f.grades}`,
    );
    return;
  }
  if (sub === 'report') {
    if (!existsSync(f.grades)) throw new Error(`Save the downloaded grades as ${f.grades}`);
    const human = JSON.parse(readFileSync(f.grades, 'utf8')) as Record<string, number>;
    for (const judge of ['groq', 'nim'] as const) {
      const ledger = readAnswerLedger(judgeLedger(name, judge));
      const judged = new Map<string, number>();
      for (const rec of ledger)
        rec.sentences.forEach((s, i) => judged.set(`${rec.key}#${i}`, s.cited));
      const r = validationReport(human, judged);
      out(
        r.n === 0
          ? `${judge}: no graded sentence has a judge result yet`
          : `${judge}: n=${r.n}, weighted kappa ${r.kappa ? `${r.kappa.value.toFixed(3)} [${r.kappa.ci95[0].toFixed(3)}, ${r.kappa.ci95[1].toFixed(3)}]` : 'undefined'}, exact agreement ${r.exactAgreement!.toFixed(3)}, ${r.accepted ? 'ACCEPTED (0.6 or higher)' : 'NOT accepted'}`,
      );
    }
    return;
  }
  throw new Error('Use: validate build | validate report');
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
  out(`unverified marker      ${fmtP(summary.markedAnswers)}  (answers with one)`);
  out(`shown differs final    ${fmtP(summary.shownDiffersFromFinal)}`);
  if (summary.citationCoverage)
    out(
      `citation coverage      ${summary.citationCoverage.mean.toFixed(3)}  [${summary.citationCoverage.ci95[0].toFixed(3)}, ${summary.citationCoverage.ci95[1].toFixed(3)}]  n=${summary.citationCoverage.n}`,
    );
  if (summary.firstDeltaMs)
    out(
      `first delta p50 ${Math.round(summary.firstDeltaMs.p50)} ms, p95 ${Math.round(summary.firstDeltaMs.p95)} ms (n=${summary.firstDeltaMs.n})`,
    );

  // Judge-based support, per judge, over the answers as they are now (cache keys match the stored text).
  const hash = answerPromptHash();
  const currentKeys = new Set(
    records.filter((r) => !declinedAnswer(r)).map((r) => answerKey(r, hash)),
  );
  const ledgers: Record<string, ReturnType<typeof readAnswerLedger>> = {};
  const supports: Record<string, ReturnType<typeof supportSummary>> = {};
  for (const judge of ['groq', 'nim'] as const) {
    const rows = readAnswerLedger(judgeLedger(name, judge)).filter(
      (r) => r.promptHash === hash && currentKeys.has(r.key),
    );
    ledgers[judge] = rows;
    if (rows.length === 0) continue;
    const sup = supportSummary(rows.map(supportCounts));
    supports[judge] = sup;
    out(
      `\njudge ${judge} (${rows[0]!.model}): ${rows.length} of ${currentKeys.size} answers judged, ${sup.claims} claim sentences`,
    );
    out(`  unsupported sentences  ${fmtR(sup.unsupportedSentenceRate)}`);
    out(`  citation precision     ${fmtR(sup.citationPrecision)}`);
    out(`  citation recall        ${fmtR(sup.citationRecall)}`);
  }
  if (ledgers.groq!.length > 0 && ledgers.nim!.length > 0) {
    const ag = judgeAgreement(ledgers.groq!, ledgers.nim!);
    out(
      `\njudges agree on cited support: ${ag.n} sentences, weighted kappa ${ag.kappa === null ? 'undefined' : ag.kappa.toFixed(3)}, claim flag agreement ${ag.claimAgreement === null ? 'n/a' : ag.claimAgreement.toFixed(3)}`,
    );
  }
  const trusted = trustedJudges(name, ledgers);
  if (Object.keys(supports).length > 0)
    out(
      `\nValidated against the owner's grades (kappa 0.6 or higher): ${trusted.length > 0 ? trusted.join(', ') : 'none yet. Treat the judge numbers as unvalidated.'}`,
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
    add('unverified-marker-answers', summary.markedAnswers);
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
    for (const judge of trusted) {
      const sup = supports[judge];
      if (!sup) continue;
      for (const [k, r] of [
        ['unsupported-sentence-rate', sup.unsupportedSentenceRate],
        ['citation-precision', sup.citationPrecision],
        ['citation-recall', sup.citationRecall],
      ] as const)
        if (r.value !== null && r.ci95) metrics[`${judge}-${k}`] = { value: r.value, ci95: r.ci95 };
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
  if (cmd === 'judge') return cmdJudge();
  if (cmd === 'nuggets') return cmdNuggets();
  if (cmd === 'validate') return cmdValidate();
  out(
    [
      'Usage:',
      '  pnpm eval:answers generate --name=<label> [--split=dev|test --final] [--only=unanswerable,adversarial] [--limit=N] [--rpm=4]',
      '  pnpm eval:answers judge --name=<label> --judge=groq|nim [--max-calls=N]',
      '  pnpm eval:answers nuggets --name=<label> --judge=groq|nim',
      '  pnpm eval:answers validate build|report --name=<label> [--n=100]',
      '  pnpm eval:answers report --name=<label> [--split=dev|test --final] [--record]',
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
