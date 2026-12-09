#!/usr/bin/env tsx
/**
 * Recommender evaluation (Plan 35 WP-13).
 *
 * Contents: `extract generate`, `extract report`. Run `pnpm eval:recommender` with no arguments for usage.
 *
 * Notes: `extract generate` runs the production `extractUserRequirements` over the extraction queries of the gold
 * set, replaying earlier turns of multi-turn edits so the previous state is carried forward like in a session, and
 * stores each outcome in `$EVAL_PRIVATE_DIR/work/wp13/<name>/extraction.jsonl`. It paces Gemini (`--rpm`, default
 * 4, under the measured 5 per minute per model), resumes, retries errored cases and stops after 5 errors in a
 * row. `extract report` is offline: per-slot accuracy and the share of messages with every slot right, with Wilson
 * intervals, split by single-turn and multi-turn; `--record` writes the public run record. Gold files
 * (`queries.jsonl`, `extraction-gold.jsonl`) come from `pnpm eval:gold`. The test split needs `--final`. A script,
 * not `src/`, so it reads `process.env` directly. Needs a Gemini key from `.env.local`; no database.
 *
 * Used by: `pnpm eval:recommender`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { RequestPacer } from '@/services/eval/gold/judge';
import { goldQuerySchema } from '@/services/eval/gold/query-set';
import { extractionGoldSchema } from '@/services/eval/gold/task-gold';
import { resolveStoreDir, sha256 } from '@/services/eval/private-store/store';
import {
  runExtractionCase,
  summarizeExtraction,
  type ExtractionOutcome,
  type Rate,
} from '@/services/eval/recommender/extraction-eval';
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

async function main() {
  const [cmd, sub] = args.filter((a) => !a.startsWith('--'));
  if (cmd === 'extract' && sub === 'generate') return cmdExtractGenerate();
  if (cmd === 'extract' && sub === 'report') return cmdExtractReport();
  out(
    [
      'Usage:',
      '  pnpm eval:recommender extract generate --name=<label> [--split=dev|test --final] [--limit=N] [--rpm=4]',
      '  pnpm eval:recommender extract report --name=<label> [--split=dev|test --final] [--record]',
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
