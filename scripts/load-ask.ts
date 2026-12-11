#!/usr/bin/env tsx
/**
 * HTTP load test of POST /api/ask against a deployed preview (Plan 35 WP-32).
 *
 * Contents: `pnpm load:ask --base-url=<https://...> --phones=<slug,slug,...> [--requests=40] [--rpm=6]
 *   [--concurrency=2] [--record] [--allow-host=<host>]`.
 *
 * Notes: sends real requests over the network to a deployment that uses the real model provider, reads the NDJSON
 * stream the way the browser does, and reports first-token and total time (p50, p95), the error rate, the number of
 * rate-limited (429) requests and the slowest `Server-Timing` stages, then a verdict against `fixtures/load/slo.json`
 * (the owner sets those targets). It never targets production by accident: only `localhost`, `127.0.0.1` and
 * `*.vercel.app` hosts are accepted unless `--allow-host` names the host exactly. Free-tier safe by default: 40
 * requests at 6 per minute; a Gemini key allows about 5 per minute per model, so raise `--rpm` only with a key pool.
 * The server rate-limits by client, so a single machine may meet 429s: they are reported, and a run with too many is
 * "unmeasurable", not a pass. Stage timings need `LOAD_OPERATOR_TOKEN` (the operator token the server checks for
 * `Server-Timing`). With `--record` a run record goes to `eval-runs/` so a number can be cited as `[run:<id>]`.
 * Redis for rate limiting is worth doing only if its stage ranks in the top three of the printed stage list.
 * Nothing here runs in CI or from the cloud session: it needs a deployment URL. A script, not `src/`.
 *
 * Used by: `pnpm load:ask`.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  evaluateSlo,
  parseServerTiming,
  readAskStream,
  summarizeLoad,
  type LoadSample,
  type Slo,
} from '@/services/eval/load/ask-load';
import { wilsonInterval, writeRunRecord } from '@/services/eval/run-record';

const repoRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);

const QUESTIONS = [
  'How is the battery life?',
  'How good is the camera in low light?',
  'Does the display get bright outdoors?',
  'How fast does it charge?',
  'How long will it get software updates?',
  'Does it get hot under load?',
];

function checkHost(base: URL): void {
  const host = base.hostname;
  const allowed = opt('allow-host');
  const safe = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.vercel.app');
  if (!safe && allowed !== host)
    throw new Error(
      `Refusing ${host}: only localhost and *.vercel.app are targeted by default. If this is the host you mean, pass --allow-host=${host}.`,
    );
}

async function one(base: URL, phoneSlug: string, query: string): Promise<LoadSample> {
  const started = performance.now();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (process.env.LOAD_OPERATOR_TOKEN)
    headers['x-operator-token'] = process.env.LOAD_OPERATOR_TOKEN;
  try {
    const res = await fetch(new URL('/api/ask', base), {
      method: 'POST',
      headers,
      body: JSON.stringify({ phoneSlug, query }),
      signal: AbortSignal.timeout(70_000),
    });
    const stages = parseServerTiming(res.headers.get('server-timing'));
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return {
        status: res.status,
        ttftMs: null,
        totalMs: null,
        completed: false,
        streamError: false,
      };
    }
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    async function* chunks() {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield { text: decoder.decode(value, { stream: true }), atMs: performance.now() - started };
      }
    }
    const streamed = await readAskStream(chunks());
    return { status: res.status, ...streamed, stages };
  } catch {
    return { status: null, ttftMs: null, totalMs: null, completed: false, streamError: false };
  }
}

async function main() {
  const baseArg = opt('base-url');
  const phones = (opt('phones') ?? '').split(',').filter(Boolean);
  if (!baseArg || phones.length === 0)
    throw new Error('usage: pnpm load:ask --base-url=<https://...> --phones=<slug,slug,...>');
  const base = new URL(baseArg);
  checkHost(base);
  const total = Number(opt('requests') ?? 40);
  const rpm = Number(opt('rpm') ?? 6);
  const concurrency = Number(opt('concurrency') ?? 2);
  const slo = JSON.parse(
    readFileSync(path.join(repoRoot, 'fixtures/load/slo.json'), 'utf8'),
  ) as Slo;
  const gapMs = 60_000 / rpm;

  out(`${total} requests to ${base.origin}, ${rpm} per minute, up to ${concurrency} in flight`);
  const samples: LoadSample[] = [];
  const inflight = new Set<Promise<void>>();
  const t0 = performance.now();
  for (let i = 0; i < total; i++) {
    const due = t0 + i * gapMs;
    const wait = due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    while (inflight.size >= concurrency) await Promise.race(inflight);
    const p: Promise<void> = one(base, phones[i % phones.length]!, QUESTIONS[i % QUESTIONS.length]!)
      .then((s) => void samples.push(s))
      .finally(() => void inflight.delete(p));
    inflight.add(p);
  }
  await Promise.all(inflight);

  const s = summarizeLoad(samples);
  const verdict = evaluateSlo(s, slo);
  const fmt = (v: number | null) => (v === null ? 'not measured' : `${Math.round(v)} ms`);
  out(
    `requests ${s.requests}: ${s.succeeded} ok, ${s.rateLimited} rate limited (429), ${s.failed} failed`,
  );
  out(`first token p50 ${fmt(s.ttftP50Ms)}, p95 ${fmt(s.ttftP95Ms)}`);
  out(`total       p50 ${fmt(s.totalP50Ms)}, p95 ${fmt(s.totalP95Ms)}`);
  out(
    `error rate  ${s.errorRate === null ? 'not measured' : `${(s.errorRate * 100).toFixed(1)}%`}`,
  );
  if (s.stageP95Ms.length > 0) {
    out('slowest stages (p95):');
    for (const st of s.stageP95Ms.slice(0, 5)) out(`  ${st.stage.padEnd(24)} ${fmt(st.p95Ms)}`);
  } else out('no Server-Timing stages (set LOAD_OPERATOR_TOKEN to see them)');
  out(`SLO verdict: ${verdict.verdict.toUpperCase()}`);
  for (const r of verdict.reasons) out(`  - ${r}`);

  if (args.includes('--record') && s.succeeded > 0) {
    const counted = s.requests - s.rateLimited;
    const metrics: Record<string, { value: number; ci95: [number, number] | null }> = {};
    const put = (k: string, v: number | null) => {
      if (v !== null) metrics[k] = { value: Math.round(v), ci95: null };
    };
    put('ttft-p50-ms', s.ttftP50Ms);
    put('ttft-p95-ms', s.ttftP95Ms);
    put('total-p50-ms', s.totalP50Ms);
    put('total-p95-ms', s.totalP95Ms);
    if (counted > 0)
      metrics['error-rate'] = {
        value: s.failed / counted,
        ci95: wilsonInterval(s.failed, counted),
      };
    metrics['rate-limited-share'] = {
      value: s.rateLimited / s.requests,
      ci95: wilsonInterval(s.rateLimited, s.requests),
    };
    const rec = writeRunRecord(path.join(repoRoot, 'eval-runs'), {
      kind: 'http-load',
      gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
      datasetHash: createHash('sha256')
        .update(JSON.stringify({ phones, QUESTIONS, rpm, concurrency }))
        .digest('hex'),
      split: 'load',
      n: s.succeeded,
      metrics,
      timestamp: new Date().toISOString(),
    });
    out(`Run record written: eval-runs/${rec.runId}.json (cite it as [run:${rec.runId}])`);
  }
  process.exit(verdict.verdict === 'fail' ? 1 : 0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(2);
});
