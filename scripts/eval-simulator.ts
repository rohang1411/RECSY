#!/usr/bin/env tsx
/**
 * Multi-turn simulator evaluation (Plan 35 WP-15).
 *
 * Contents: `generate` and `report`. Run `pnpm eval:simulator` with no arguments for usage.
 *
 * Notes: `generate` builds a persona card from each recommendation persona of the gold set (dev split by default,
 * the test split needs `--final`), plays a Groq-hosted user simulator (a different model family from the Gemini
 * system under test; `--simulator=nim` also works) against the production requirement extractor and ranker, and
 * stores each dialogue in `$EVAL_PRIVATE_DIR/work/wp15/<name>/dialogues.jsonl`. The simulator sees only its card
 * (budget, priorities, features, platform, a budget change) and never the catalog; every simulated message passes
 * the leakage classifier and a dialogue that names a phone, a brand or a spec outside its card is discarded and
 * counted. Simulator calls go through the `nightly` call budget; extraction is paced under the measured Gemini
 * limit (`--rpm`, default 4). It resumes, and stops after 5 errors in a row. `report` is offline: slot capture,
 * slot retention, mutation responsiveness and turns to an acceptable pick with Wilson intervals, plus the
 * discard rate; `--record` writes the public run record. These are simulator results, not user results.
 * A script, not `src/`, so it reads `process.env` directly. `generate` needs `DATABASE_URL`, a Gemini key and the
 * simulator provider key from `.env.local`.
 *
 * Used by: `pnpm eval:simulator`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { RequestPacer } from '@/services/eval/gold/judge';
import { goldQuerySchema } from '@/services/eval/gold/query-set';
import { recommendationGoldSchema } from '@/services/eval/gold/task-gold';
import { CallBudget, ledgerPath } from '@/services/eval/private-store/call-budget';
import { resolveStoreDir, sha256 } from '@/services/eval/private-store/store';
import { evaluatePersona } from '@/services/eval/recommender/ranker-eval';
import { writeRunRecord } from '@/services/eval/run-record';
import { runDialogue, type DialogueRecord } from '@/services/eval/simulator/dialogue';
import { summarizeDialogues, type Rate } from '@/services/eval/simulator/metrics';
import { cardFromGold } from '@/services/eval/simulator/persona-card';

import { JUDGES, judgeClient, type JudgeName } from './lib/judges';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);
const wp10 = (f: string) => path.join(store(), 'work', 'wp10', f);
const runDir = (name: string) => path.join(store(), 'work', 'wp15', name);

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

async function cmdGenerate() {
  const name = nameArg();
  const split = splitArg();
  const rpm = Number(opt('rpm') ?? 4);
  const limit = Number(opt('limit') ?? Infinity);
  const seed = Number(opt('seed') ?? 15);
  const mutationShare = Number(opt('mutation-share') ?? 0.5);
  const simName = (opt('simulator') ?? 'groq') as JudgeName;
  if (!(simName in JUDGES)) throw new Error('--simulator must be groq or nim');
  const file = path.join(runDir(name), 'dialogues.jsonl');
  mkdirSync(runDir(name), { recursive: true });
  const done = new Set(
    jsonl<DialogueRecord>(file)
      .filter((d) => d.error === null)
      .map((d) => d.cardId),
  );
  const gold = new Map(
    jsonl<unknown>(wp10('recommendation-gold.jsonl')).map((g) => {
      const p = recommendationGoldSchema.parse(g);
      return [p.id, p] as const;
    }),
  );
  const personas = jsonl<unknown>(wp10('queries.jsonl'))
    .map((q) => goldQuerySchema.parse(q))
    .filter((q) => q.task === 'recommendation' && q.split === split)
    .flatMap((q) => {
      const g = gold.get(q.id);
      return g ? [{ query: q, gold: g }] : [];
    })
    .filter((c) => !done.has(c.query.id))
    .slice(0, limit);
  out(`${done.size} dialogues stored; ${personas.length} to run (split ${split})`);

  const [
    { getDb },
    { loadRecommendationCatalog },
    { rankCandidates },
    { getLlm },
    { ASPECT_NAMES },
    { extractUserRequirements },
  ] = await Promise.all([
    import('@/services/db/client'),
    import('@/services/recommender/catalog'),
    import('@/services/recommender/match'),
    import('@/services/llm'),
    import('@/lib/constants'),
    import('@/services/recommender/extract-requirements'),
  ]);
  const catalog = await loadRecommendationCatalog(getDb());
  const phoneNames = [...new Set(catalog.flatMap((p) => [p.model, `${p.brand} ${p.model}`]))];
  const brands = [...new Set(catalog.map((p) => p.brand))];
  const weights = new Map(ASPECT_NAMES.map((a) => [a, 1 / ASPECT_NAMES.length]));
  const llm = getLlm();
  const sim = judgeClient(simName);
  const budget = new CallBudget(ledgerPath(store()));
  const pool = opt('pool') ?? 'nightly';
  const mkPacer = (r: number) =>
    new RequestPacer(
      r,
      Number.MAX_SAFE_INTEGER,
      Date.now,
      (ms) => new Promise((res) => setTimeout(res, ms)),
    );
  const extractPacer = mkPacer(rpm);
  const simPacer = mkPacer(JUDGES[simName].rpm);

  let streak = 0;
  let n = 0;
  for (const c of personas) {
    const idx = n;
    const card = cardFromGold(c.gold, seed + idx, {
      withMutation: ((idx * 7919) % 100) / 100 < mutationShare,
    });
    const rec = await runDialogue({
      card,
      phoneNames,
      brands,
      simulate: async (prompt) => {
        budget.reserve(pool, 1);
        await simPacer.wait(0);
        return sim.complete(prompt);
      },
      respond: async (message, previous) => {
        await extractPacer.wait(0);
        const requirements = await extractUserRequirements({
          llm,
          userMessage: message,
          previous,
          regionCode: 'US',
        });
        const ranked = rankCandidates(catalog, requirements, weights, { now: new Date() });
        const picks = ranked.picks.flatMap((p) => {
          const e = catalog.find((x) => x.phoneId === p.phoneId);
          return e ? [e] : [];
        });
        const final = {
          ...c.gold,
          budget_max_usd: card.mutation?.newBudget ?? c.gold.budget_max_usd,
        };
        const r = evaluatePersona({
          id: card.id,
          gold: final,
          expectInfeasible: false,
          catalog,
          picks,
          keeps: (entry) =>
            rankCandidates([entry], requirements, weights, { now: new Date() }).funnel
              ?.specEligibleCount === 1,
        });
        return {
          requirements,
          pickSlugs: picks.map((p) => p.slug),
          acceptable: r.picks > 0 && r.violatingPicks === 0 && r.unverifiedPicks === 0,
        };
      },
    });
    // The card is stored with the dialogue so `report` can rescore without regenerating.
    appendFileSync(file, JSON.stringify({ ...rec, card }) + '\n');
    n += 1;
    streak = rec.error ? streak + 1 : 0;
    if (rec.error) out(`  ${c.query.id}: ${rec.error}`);
    if (n % 5 === 0) out(`  ${n}/${personas.length}`);
    if (streak >= 5) {
      out('Stopping after 5 errors in a row. Run the same command to resume.');
      break;
    }
  }
  out(`Done. Stored in ${file}`);
}

const fmt = (r: Rate) =>
  r.value === null
    ? 'n/a'
    : `${r.value.toFixed(3)}  [${r.ci95![0].toFixed(3)}, ${r.ci95![1].toFixed(3)}]  ${r.num}/${r.den}`;

function cmdReport() {
  const name = nameArg();
  const items = jsonl<DialogueRecord>(path.join(runDir(name), 'dialogues.jsonl')).filter(
    (d) => d.error === null,
  );
  if (items.length === 0) throw new Error('No finished dialogues. Run `generate` first.');
  const s = summarizeDialogues(items);
  out(`${s.dialogues} dialogues; ${s.discarded} discarded for leakage (${fmt(s.discardRate)})`);
  out(`dialogues with an early reveal (kept): ${s.earlyRevealDialogues}`);
  out(`slot capture (said now, held now)        ${fmt(s.capture)}`);
  out(`slot retention (said earlier, still held) ${fmt(s.retention)}`);
  out(`budget change followed immediately        ${fmt(s.mutation)}`);
  out(`dialogues with an acceptable pick         ${fmt(s.acceptableWithinMax)}`);
  out(`median turns to acceptable pick: ${s.medianTurnsToAcceptable ?? 'n/a'}`);
  out('Simulator results, not user results.');
  if (flag('record')) {
    const metrics: Record<string, { value: number; ci95: [number, number] | null }> = {};
    const add = (k: string, r: Rate) => {
      if (r.value !== null) metrics[k] = { value: r.value, ci95: r.ci95 };
    };
    add('simulator-discard-rate', s.discardRate);
    add('slot-capture', s.capture);
    add('slot-retention', s.retention);
    add('mutation-responsiveness', s.mutation);
    add('acceptable-pick-rate', s.acceptableWithinMax);
    if (s.medianTurnsToAcceptable !== null)
      metrics['median-turns-to-acceptable'] = { value: s.medianTurnsToAcceptable, ci95: null };
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'multi-turn-simulator',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: sha256(readFileSync(wp10('recommendation-gold.jsonl'), 'utf8')).slice(0, 16),
      split: opt('split') ?? 'dev',
      n: s.dialogues,
      metrics,
      models: { simulator: JUDGES[(opt('simulator') ?? 'groq') as JudgeName].model },
      timestamp: new Date().toISOString(),
    });
    out(`wrote eval-runs/${rec.runId}.json`);
  }
}

async function main() {
  const cmd = args[0];
  if (cmd === 'generate') return cmdGenerate();
  if (cmd === 'report') return cmdReport();
  out(
    [
      'Usage: pnpm eval:simulator <command> --name=<label>',
      '  generate [--split=dev] [--limit=N] [--rpm=4] [--simulator=groq|nim] [--mutation-share=0.5]',
      '  report   [--record]   offline summary with Wilson intervals',
    ].join('\n'),
  );
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
