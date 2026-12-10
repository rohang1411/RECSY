#!/usr/bin/env tsx
/**
 * Scorecard validity measurement (Plan 35 WP-14).
 *
 * Contents: `sample`, `snapshot`, `repeat`, `report`. Run `pnpm eval:scorecard` with no arguments for usage.
 *
 * Notes: `sample` picks a price-stratified, seeded sample of active phones that have all seven aspects and writes
 * it to `$EVAL_PRIVATE_DIR/work/wp14/<name>/phones.json`. `snapshot --label=<l>` stores the current `aspects`
 * rows of those phones (no LLM). `repeat --runs=3` reruns the production scorecard agent with `force` on the
 * sampled phones and snapshots after each run (20 phones x 7 aspects x 3 runs = 420 extraction calls; this
 * overwrites the stored scores of those phones with the newest run, which is what a normal refresh does). To compare
 * two models, run `repeat` again with `--label-prefix=<b>` and another `LLM_CHAT_MODEL` in the environment. `report`
 * is offline: test-retest SD and within-segment rank flips, inter-model Spearman (with `--compare=<prefix>`),
 * agreement with catalog anchors (battery capacity, peak brightness, wired charging power), confidence
 * calibration, and the WP-25 decision rule. `--record` writes a public run record with counts and intervals only.
 * A script, not `src/`, so it reads `process.env` directly. Needs `DATABASE_URL` and (for `repeat`) a Gemini key.
 *
 * Used by: `pnpm eval:scorecard`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ASPECT_NAMES } from '@/lib/constants';
import { PhoneSpecSchema } from '@/features/phones/schema';
import { resolveStoreDir, sha256 } from '@/services/eval/private-store/store';
import { writeRunRecord } from '@/services/eval/run-record';
import {
  anchorAgreement,
  confidenceCalibration,
  decideBradleyTerry,
  interModel,
  priceSegment,
  testRetest,
  type ScoreObs,
  type Snapshot,
} from '@/services/eval/scorecard/validity';
import { seededRandom } from '@/services/eval/gold/agreement';

const repoRoot = path.resolve(__dirname, '..');
const store = () => resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);
const runDir = (name: string) => path.join(store(), 'work', 'wp14', name);

function nameArg(): string {
  const name = opt('name');
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('Pass --name=<lowercase-label>');
  return name;
}

interface SamplePhone {
  readonly id: string;
  readonly slug: string;
  readonly brand: string;
  readonly model: string;
  readonly segment: string;
  readonly anchors: { battery_mah?: number; peak_nits?: number; wired_w?: number };
}

async function cmdSample() {
  const name = nameArg();
  const n = Number(opt('phones') ?? 20);
  const seed = Number(opt('seed') ?? 35);
  const { getDb } = await import('@/services/db/client');
  const { phones, aspects } = await import('@/services/db/schema');
  const { eq, sql } = await import('drizzle-orm');
  const db = getDb();
  const rows = await db
    .select({
      id: phones.id,
      slug: phones.slug,
      brand: phones.brand,
      model: phones.model,
      msrp: phones.msrpUsd,
      spec: phones.specJson,
      n: sql<number>`count(${aspects.id})::int`,
    })
    .from(phones)
    .leftJoin(aspects, eq(aspects.phoneId, phones.id))
    .where(eq(phones.status, 'active'))
    .groupBy(phones.id);
  const eligible = rows.filter((r) => r.n >= ASPECT_NAMES.length);
  const bySeg = new Map<string, typeof eligible>();
  for (const r of eligible) {
    const seg = priceSegment(r.msrp === null ? null : Number(r.msrp));
    bySeg.set(seg, [...(bySeg.get(seg) ?? []), r]);
  }
  const rand = seededRandom(seed);
  const segs = [...bySeg.keys()].sort();
  const picked: SamplePhone[] = [];
  const pools = new Map(
    segs.map((s) => [
      s,
      [...bySeg.get(s)!].sort((a, b) => a.slug.localeCompare(b.slug)).sort(() => rand() - 0.5),
    ]),
  );
  while (picked.length < n && [...pools.values()].some((p) => p.length > 0)) {
    for (const s of segs) {
      const r = pools.get(s)!.shift();
      if (!r || picked.length >= n) continue;
      const parsed = PhoneSpecSchema.safeParse(r.spec);
      const spec = parsed.success ? parsed.data : null;
      picked.push({
        id: r.id,
        slug: r.slug,
        brand: r.brand,
        model: r.model,
        segment: s,
        anchors: {
          battery_mah: spec?.battery_mah,
          peak_nits: spec?.display.peak_brightness_nits,
          wired_w: spec?.charging.wired_w,
        },
      });
    }
  }
  mkdirSync(runDir(name), { recursive: true });
  writeFileSync(path.join(runDir(name), 'phones.json'), JSON.stringify(picked, null, 2));
  out(
    `${eligible.length} eligible phones; sampled ${picked.length} across ${segs.length} segments`,
  );
}

function loadSample(name: string): SamplePhone[] {
  const f = path.join(runDir(name), 'phones.json');
  if (!existsSync(f)) throw new Error('Run `sample` first');
  return JSON.parse(readFileSync(f, 'utf8')) as SamplePhone[];
}

async function takeSnapshot(name: string, label: string): Promise<number> {
  const sample = loadSample(name);
  const bySlug = new Map(sample.map((p) => [p.id, p]));
  const { getDb } = await import('@/services/db/client');
  const { aspects, aspectDefinitions } = await import('@/services/db/schema');
  const { eq, inArray } = await import('drizzle-orm');
  const db = getDb();
  const rows = await db
    .select({
      phoneId: aspects.phoneId,
      aspect: aspectDefinitions.aspect,
      score: aspects.score,
      confidence: aspects.confidence,
    })
    .from(aspects)
    .innerJoin(aspectDefinitions, eq(aspects.aspectDefinitionId, aspectDefinitions.id))
    .where(
      inArray(
        aspects.phoneId,
        sample.map((p) => p.id),
      ),
    );
  const obs: ScoreObs[] = rows.flatMap((r) => {
    const p = bySlug.get(r.phoneId);
    return p
      ? [
          {
            slug: p.slug,
            aspect: r.aspect,
            score: Number(r.score),
            confidence: Number(r.confidence),
            segment: p.segment,
          },
        ]
      : [];
  });
  writeFileSync(
    path.join(runDir(name), `snapshot-${label}.json`),
    JSON.stringify({ label, rows: obs }),
  );
  return obs.length;
}

async function cmdSnapshot() {
  const label = opt('label');
  if (!label || !/^[a-z0-9][a-z0-9-]*$/.test(label))
    throw new Error('Pass --label=<lowercase-label>');
  out(`stored ${await takeSnapshot(nameArg(), label)} rows`);
}

async function cmdRepeat() {
  const name = nameArg();
  const runs = Number(opt('runs') ?? 3);
  const prefix = opt('label-prefix') ?? 'run';
  const sample = loadSample(name);
  const [{ getDb }, { getLlm }, { logger }, { createHybridRetriever }, { runScorecardForPhone }] =
    await Promise.all([
      import('@/services/db/client'),
      import('@/services/llm'),
      import('@/services/logger'),
      import('@/services/retrieval/factory'),
      import('@/services/scorecard/agent'),
    ]);
  const db = getDb();
  const retriever = createHybridRetriever();
  const llm = getLlm();
  const log = logger.child({ script: 'eval-scorecard' });
  for (let i = 1; i <= runs; i += 1) {
    let failed = 0;
    for (const p of sample) {
      const r = await runScorecardForPhone({
        phoneId: p.id,
        brand: p.brand,
        model: p.model,
        db,
        retriever,
        llm,
        log,
        force: true,
      });
      failed += r.failed;
    }
    const rows = await takeSnapshot(name, `${prefix}${i}`);
    out(`run ${i}/${runs}: ${rows} rows stored, ${failed} aspect failures`);
  }
}

function loadSnapshots(name: string, prefix: string): Snapshot[] {
  const dir = runDir(name);
  const snaps: Snapshot[] = [];
  for (let i = 1; ; i += 1) {
    const f = path.join(dir, `snapshot-${prefix}${i}.json`);
    if (!existsSync(f)) break;
    snaps.push(JSON.parse(readFileSync(f, 'utf8')) as Snapshot);
  }
  return snaps;
}

const fmt = (x: number | null, d = 3) => (x === null ? 'n/a' : x.toFixed(d));

function cmdReport() {
  const name = nameArg();
  const prefix = opt('label-prefix') ?? 'run';
  const snaps = loadSnapshots(name, prefix);
  if (snaps.length < 2)
    throw new Error(`Need at least 2 snapshots named ${prefix}1, ${prefix}2 ...`);
  const sample = loadSample(name);
  const tr = testRetest(snaps);
  const anchorsOf = (pick: (p: SamplePhone) => number | undefined) =>
    new Map(sample.flatMap((p) => (pick(p) === undefined ? [] : [[p.slug, pick(p)!] as const])));
  const anchors = anchorAgreement(snaps, [
    {
      def: { name: 'battery-capacity-mah', aspect: 'battery' },
      values: anchorsOf((p) => p.anchors.battery_mah),
    },
    {
      def: { name: 'wired-charging-w-vs-battery', aspect: 'battery' },
      values: anchorsOf((p) => p.anchors.wired_w),
    },
    {
      def: { name: 'peak-brightness-nits', aspect: 'display' },
      values: anchorsOf((p) => p.anchors.peak_nits),
    },
  ]);
  const cal = confidenceCalibration(snaps);
  const decision = decideBradleyTerry({ flipRate: tr.flipRate, anchors });
  out(`runs ${tr.runs}, cells ${tr.cells}`);
  out(`test-retest: mean SD ${fmt(tr.meanSd)}, max SD ${fmt(tr.maxSd)}`);
  for (const [a, v] of Object.entries(tr.sdByAspect)) out(`  SD ${a}: ${fmt(v)}`);
  out(
    `within-segment pairs flipped: ${tr.pairsFlipped} of ${tr.pairsCompared} (${fmt(tr.flipRate)})`,
  );
  for (const a of anchors)
    out(`anchor ${a.name} (${a.aspect}): rho ${fmt(a.rho)} over ${a.phones} phones`);
  out(
    `confidence calibration rho ${fmt(cal.rho)}; MAD by confidence tercile ${cal.madByTercile.map((x) => fmt(x)).join(' / ')}`,
  );
  let modelRho: number | null = null;
  const cmp = opt('compare');
  if (cmp) {
    const other = loadSnapshots(name, cmp);
    if (other.length === 0) throw new Error(`No snapshots with prefix ${cmp}`);
    const im = interModel(snaps, other);
    modelRho = im.overallRho;
    out(`inter-model rho ${fmt(im.overallRho)} over ${im.pairs} cells`);
    for (const [a, v] of Object.entries(im.rhoByAspect)) out(`  ${a}: ${fmt(v)}`);
  }
  out(
    decision.insufficient
      ? 'decision: not enough data'
      : `decision: ${decision.triggerWp25 ? 'START WP-25 (pairwise scorecard)' : 'keep the absolute scorecard'}${decision.reasons.length ? ` (${decision.reasons.join('; ')})` : ''}`,
  );
  if (flag('record')) {
    const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim();
    const metrics: Record<string, { value: number; ci95: null }> = {
      'test-retest-mean-sd': { value: tr.meanSd, ci95: null },
    };
    if (tr.flipRate !== null)
      metrics['within-segment-flip-rate'] = { value: tr.flipRate, ci95: null };
    if (cal.rho !== null) metrics['confidence-calibration-rho'] = { value: cal.rho, ci95: null };
    if (modelRho !== null) metrics['inter-model-rho'] = { value: modelRho, ci95: null };
    for (const a of anchors)
      if (a.rho !== null) metrics[`anchor-rho-${a.name}`] = { value: a.rho, ci95: null };
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'scorecard-validity',
      gitSha,
      datasetHash: sha256(JSON.stringify(sample.map((p) => p.slug))).slice(0, 16),
      split: 'dev',
      n: tr.cells,
      metrics,
      timestamp: new Date().toISOString(),
    });
    out(`wrote eval-runs/${rec.runId}.json`);
  }
}

async function main() {
  const cmd = args[0];
  if (cmd === 'sample') return cmdSample();
  if (cmd === 'snapshot') return cmdSnapshot();
  if (cmd === 'repeat') return cmdRepeat();
  if (cmd === 'report') return cmdReport();
  out(
    [
      'Usage: pnpm eval:scorecard <command> --name=<label>',
      '  sample   [--phones=20] [--seed=35]            pick a price-stratified phone sample (needs DATABASE_URL)',
      '  snapshot --label=<l>                          store current aspect rows of the sample',
      '  repeat   [--runs=3] [--label-prefix=run]      rerun the scorecard agent (LLM calls) and snapshot each run',
      '  report   [--label-prefix=run] [--compare=<p>] [--record]   offline statistics and the WP-25 decision',
    ].join('\n'),
  );
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
