#!/usr/bin/env tsx
/**
 * Recommender evaluation (Plan 35 WP-13).
 *
 * Contents: `extract generate`, `extract report`, `rank`. Run `pnpm eval:recommender` with no arguments for usage.
 *
 * Notes: `extract generate` runs the production `extractUserRequirements` over the extraction queries of the gold
 * set, replaying earlier turns of multi-turn edits so the previous state is carried forward like in a session, and
 * stores each outcome in `$EVAL_PRIVATE_DIR/work/wp13/<name>/extraction.jsonl`. It paces Gemini (`--rpm`, default
 * 4, under the measured 5 per minute per model), resumes, retries errored cases and stops after 5 errors in a
 * row. `extract report` is offline: per-slot accuracy and the share of messages with every slot right, with Wilson
 * intervals, split by single-turn and multi-turn; `--record` writes the public run record. Gold files
 * (`queries.jsonl`, `extraction-gold.jsonl`) come from `pnpm eval:gold`. The test split needs `--final`. A script,
 * not `src/`, so it reads `process.env` directly. `extract generate` needs a Gemini key from `.env.local`.
 *
 * `rank` loads the live catalog and runs the production ranker on the constraints of each persona in
 * `recommendation-gold.jsonl` (no LLM call, no quota). It reports constraint violations, unconfirmed picks, empty
 * results, wrongly excluded phones and coverage with Wilson intervals; see `ranker-eval.ts` for definitions and the
 * limits of the verifier. It needs `DATABASE_URL` and writes per-persona results to
 * `work/wp13/<name>/ranking.jsonl`.
 *
 * Used by: `pnpm eval:recommender`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { RequestPacer } from '@/services/eval/gold/judge';
import { goldQuerySchema } from '@/services/eval/gold/query-set';
import {
  buildPreferenceHtml,
  choosePairs,
  preferenceAgreement,
  preferenceFacts,
  type PreferencePair,
} from '@/services/eval/gold/preferences';
import { extractionGoldSchema, recommendationGoldSchema } from '@/services/eval/gold/task-gold';
import { resolveStoreDir, sha256 } from '@/services/eval/private-store/store';
import {
  runExtractionCase,
  summarizeExtraction,
  type ExtractionOutcome,
  type Rate,
} from '@/services/eval/recommender/extraction-eval';
import {
  evaluatePersona,
  personaRequirements,
  summarizeRanker,
  type PersonaResult,
} from '@/services/eval/recommender/ranker-eval';
import { writeRunRecord } from '@/services/eval/run-record';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);
const wp10 = (f: string) => path.join(store(), 'work', 'wp10', f);
const runDir = (name: string) => path.join(store(), 'work', 'wp13', name);

function jsonl<T>(f: string): T[] {
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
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

function loadCases(split: string) {
  const gold = new Map(
    jsonl<unknown>(wp10('extraction-gold.jsonl')).map((g) => {
      const p = extractionGoldSchema.parse(g);
      return [p.id, p] as const;
    }),
  );
  return jsonl<unknown>(wp10('queries.jsonl'))
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'extraction' && q.split === split)
    .flatMap((q) => {
      const g = gold.get(q.id);
      return g ? [{ query: q, gold: g }] : [];
    });
}

async function cmdExtractGenerate() {
  const name = nameArg();
  const split = splitArg();
  const rpm = Number(opt('rpm') ?? 4);
  const limit = Number(opt('limit') ?? Infinity);
  const file = path.join(runDir(name), 'extraction.jsonl');
  mkdirSync(runDir(name), { recursive: true });
  const done = new Set(
    jsonl<ExtractionOutcome>(file)
      .filter((r) => r.error === null)
      .map((r) => r.queryId),
  );
  const todo = loadCases(split)
    .filter((c) => !done.has(c.query.id))
    .slice(0, limit);
  out(
    `${done.size} cases already stored; ${todo.length} to run (split ${split}, ${rpm} calls per minute)`,
  );
  const [{ getLlm }, { extractUserRequirements }] = await Promise.all([
    import('@/services/llm'),
    import('@/services/recommender/extract-requirements'),
  ]);
  const llm = getLlm();
  const pacer = new RequestPacer(
    rpm,
    Number.MAX_SAFE_INTEGER,
    Date.now,
    (ms) => new Promise((r) => setTimeout(r, ms)),
  );
  let streak = 0;
  let n = 0;
  for (const c of todo) {
    const outcome = await runExtractionCase({
      queryId: c.query.id,
      priorTurns: c.gold.prior_turns,
      message: c.query.text,
      expected: c.gold.expected,
      extract: async (message, previous) => {
        await pacer.wait(0);
        return extractUserRequirements({ llm, userMessage: message, previous, regionCode: 'US' });
      },
    });
    appendFileSync(file, JSON.stringify(outcome) + '\n');
    n += 1;
    streak = outcome.error ? streak + 1 : 0;
    if (outcome.error) out(`  ${c.query.id}: ${outcome.error}`);
    if (n % 10 === 0) out(`  ${n}/${todo.length}`);
    if (streak >= 5) {
      out(
        'Stopped after 5 errors in a row (probably quota). Run the same command again later to resume.',
      );
      break;
    }
  }
  out(`Ran ${n} cases into ${file}`);
}

const fmt = (r: Rate) =>
  r.value === null
    ? 'n/a (no cases)'
    : `${r.value.toFixed(3)}  [${r.ci95![0].toFixed(3)}, ${r.ci95![1].toFixed(3)}]  ${r.ok}/${r.total}`;

function cmdExtractReport() {
  const name = nameArg();
  const split = splitArg();
  const ids = new Set(loadCases(split).map((c) => c.query.id));
  const latest = new Map<string, ExtractionOutcome>();
  for (const o of jsonl<ExtractionOutcome>(path.join(runDir(name), 'extraction.jsonl')))
    latest.set(o.queryId, o);
  const outcomes = [...latest.values()].filter((o) => ids.has(o.queryId));
  if (outcomes.length === 0)
    throw new Error(`No stored outcomes for "${name}" on the ${split} split.`);
  const s = summarizeExtraction(outcomes);
  out(`${s.cases} cases (${s.errors} errored, left out of the rates)`);
  out(`every slot right      ${fmt(s.allSlots)}`);
  out(`  single-turn         ${fmt(s.singleTurnAllSlots)}`);
  out(`  multi-turn edits    ${fmt(s.multiTurnAllSlots)}`);
  for (const [slot, r] of Object.entries(s.perSlot)) out(`${slot.padEnd(22)}${fmt(r)}`);
  if (flag('record')) {
    const metrics: Record<string, { value: number; ci95: [number, number] | null }> = {};
    const add = (k: string, r: Rate) => {
      if (r.value !== null) metrics[k] = { value: r.value, ci95: r.ci95 };
    };
    add('all-slots', s.allSlots);
    add('single-turn-all-slots', s.singleTurnAllSlots);
    add('multi-turn-all-slots', s.multiTurnAllSlots);
    for (const [slot, r] of Object.entries(s.perSlot)) add(`slot-${slot.replace(/_/g, '-')}`, r);
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'extraction-v1',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: sha256(
        readFileSync(wp10('queries.jsonl'), 'utf8') +
          readFileSync(wp10('extraction-gold.jsonl'), 'utf8'),
      ),
      split,
      n: s.cases - s.errors,
      metrics,
      timestamp: new Date().toISOString(),
    });
    out(`Run record written: eval-runs/${rec.runId}.json (cite it as [run:${rec.runId}])`);
  }
}

async function cmdRank() {
  const name = nameArg();
  const split = splitArg();
  const gold = new Map(
    jsonl<unknown>(wp10('recommendation-gold.jsonl')).map((g) => {
      const p = recommendationGoldSchema.parse(g);
      return [p.id, p] as const;
    }),
  );
  const cases = jsonl<unknown>(wp10('queries.jsonl'))
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'recommendation' && q.split === split)
    .flatMap((q) => {
      const g = gold.get(q.id);
      return g ? [{ query: q, gold: g }] : [];
    });
  if (cases.length === 0) throw new Error(`No recommendation personas on the ${split} split.`);
  const [{ getDb }, { loadRecommendationCatalog }, { rankCandidates }, { ASPECT_NAMES }] =
    await Promise.all([
      import('@/services/db/client'),
      import('@/services/recommender/catalog'),
      import('@/services/recommender/match'),
      import('@/lib/constants'),
    ]);
  const catalog = await loadRecommendationCatalog(getDb());
  const weights = new Map(ASPECT_NAMES.map((a) => [a, 1 / ASPECT_NAMES.length]));
  const now = new Date();
  const results: PersonaResult[] = cases.map((c) => {
    const ranked = rankCandidates(catalog, personaRequirements(c.gold), weights, { now });
    const picks = ranked.picks.flatMap((p) => {
      const entry = catalog.find((x) => x.phoneId === p.phoneId);
      return entry ? [entry] : [];
    });
    const requirements = personaRequirements(c.gold);
    return evaluatePersona({
      keeps: (entry) =>
        rankCandidates([entry], requirements, weights, { now }).funnel?.specEligibleCount === 1,
      id: c.query.id,
      gold: c.gold,
      expectInfeasible: c.query.answerability === 'unanswerable',
      catalog,
      picks,
      now,
    });
  });
  mkdirSync(runDir(name), { recursive: true });
  writeFileSync(
    path.join(runDir(name), 'ranking.jsonl'),
    results.map((r) => JSON.stringify(r)).join('\n') + '\n',
  );
  const s = summarizeRanker(results, catalog.length);
  out(`${s.personas} personas on the ${split} split, catalog of ${catalog.length} phones`);
  out(`picks break a constraint     ${fmt(s.violation)}`);
  out(`picks not confirmable        ${fmt(s.unverified)}`);
  out(`feasible but no picks        ${fmt(s.feasibleButEmpty)}`);
  out(`infeasible but got picks     ${fmt(s.infeasibleWithPicks)}`);
  out(`personas with wrongly excl.  ${fmt(s.wronglyExcludedPersonas)}`);
  out(`phones wrongly excluded (summed over personas): ${s.wronglyExcludedPhones}`);
  out(`personas with undecidable  ${fmt(s.undecidablePersonas)}`);
  out(`coverage: ${s.coverage.distinct} distinct phones picked of ${s.coverage.catalog}`);
  if (flag('record')) {
    const metrics: Record<string, { value: number; ci95: [number, number] | null }> = {};
    const add = (k: string, r: Rate) => {
      if (r.value !== null) metrics[k] = { value: r.value, ci95: r.ci95 };
    };
    add('constraint-violation-rate', s.violation);
    add('unconfirmed-pick-rate', s.unverified);
    add('feasible-but-empty-rate', s.feasibleButEmpty);
    add('infeasible-with-picks-rate', s.infeasibleWithPicks);
    add('wrongly-excluded-persona-rate', s.wronglyExcludedPersonas);
    add('undecidable-persona-rate', s.undecidablePersonas);
    metrics['catalog-coverage'] = {
      value: s.coverage.distinct / (s.coverage.catalog || 1),
      ci95: null,
    };
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'ranker-constraints-v1',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: sha256(
        readFileSync(wp10('queries.jsonl'), 'utf8') +
          readFileSync(wp10('recommendation-gold.jsonl'), 'utf8'),
      ),
      split,
      n: s.personas,
      metrics,
      timestamp: now.toISOString(),
    });
    out(`Run record written: eval-runs/${rec.runId}.json (cite it as [run:${rec.runId}])`);
  }
}

/** Pairs of feasible phones for a person to choose between, and the report on how often the ranker agrees. */
async function cmdPrefs(sub: 'build' | 'report') {
  const dir = runDir(nameArg());
  const pairsFile = path.join(dir, 'pairs.json');
  if (sub === 'report') {
    const answers = opt('answers');
    if (!answers) throw new Error('Pass --answers=<preferences.json>');
    const r = preferenceAgreement(
      JSON.parse(readFileSync(pairsFile, 'utf8')) as PreferencePair[],
      JSON.parse(readFileSync(answers, 'utf8')) as Record<string, string>,
    );
    out(`${r.answered}/${r.pairs} answered, ${r.clear} with a clear choice`);
    out(
      r.value === null
        ? 'agreement: n/a'
        : `ranker agrees  ${r.value.toFixed(3)}  [${r.ci95![0].toFixed(3)}, ${r.ci95![1].toFixed(3)}]  ${r.agreed}/${r.clear}`,
    );
    return;
  }
  const split = splitArg();
  const gold = new Map(
    jsonl<unknown>(wp10('recommendation-gold.jsonl')).map((g) => {
      const p = recommendationGoldSchema.parse(g);
      return [p.id, p] as const;
    }),
  );
  const queries = jsonl<unknown>(wp10('queries.jsonl'))
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'recommendation' && q.split === split);
  const [{ getDb }, { loadRecommendationCatalog }, { rankCandidates }, { ASPECT_NAMES }] =
    await Promise.all([
      import('@/services/db/client'),
      import('@/services/recommender/catalog'),
      import('@/services/recommender/match'),
      import('@/lib/constants'),
    ]);
  const catalog = await loadRecommendationCatalog(getDb());
  const weights = new Map(ASPECT_NAMES.map((a) => [a, 1 / ASPECT_NAMES.length]));
  const now = new Date();
  const pairs = queries.flatMap((q) => {
    const g = gold.get(q.id);
    if (!g) return [];
    const requirements = personaRequirements(g);
    const rank = (entries: typeof catalog) =>
      rankCandidates(entries, requirements, weights, { now });
    const picked = rank(catalog).picks.flatMap((p) => {
      const entry = catalog.find((x) => x.phoneId === p.phoneId);
      return entry ? [entry] : [];
    });
    const others = catalog.filter(
      (e) => !picked.includes(e) && rank([e]).funnel?.specEligibleCount === 1,
    );
    return choosePairs(
      { id: q.id, request: q.text },
      picked,
      others,
      (e) => ({ name: `${e.brand} ${e.model}`, facts: preferenceFacts(e) }),
      (x, y) => (rank([x, y]).picks[0]?.phoneId === y.phoneId ? y : x),
    );
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(pairsFile, JSON.stringify(pairs, null, 1));
  const page = path.join(dir, 'preferences.html');
  writeFileSync(page, buildPreferenceHtml(pairs));
  out(`${pairs.length} pairs written to ${page}`);
}

async function main() {
  const [cmd, sub] = args.filter((a) => !a.startsWith('--'));
  if (cmd === 'extract' && sub === 'generate') return cmdExtractGenerate();
  if (cmd === 'extract' && sub === 'report') return cmdExtractReport();
  if (cmd === 'rank') return cmdRank();
  if (cmd === 'prefs' && (sub === 'build' || sub === 'report')) return cmdPrefs(sub);
  out(
    [
      'Usage:',
      '  pnpm eval:recommender extract generate --name=<label> [--split=dev|test --final] [--limit=N] [--rpm=4]',
      '  pnpm eval:recommender extract report --name=<label> [--split=dev|test --final] [--record]',
      '  pnpm eval:recommender rank --name=<label> [--split=dev|test --final] [--record]   (needs DATABASE_URL)',
      '  pnpm eval:recommender prefs build --name=<label>    (needs DATABASE_URL)',
      '  pnpm eval:recommender prefs report --name=<label> --answers=<preferences.json>',
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
