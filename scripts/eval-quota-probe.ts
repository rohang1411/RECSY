#!/usr/bin/env tsx
/**
 * Measure the Gemini free-tier request limits for the configured key pool.
 *
 * Contents: CLI for `pnpm eval:quota`. Flags: `--models=a,b` (default: chat and balanced models),
 * `--embedding` (also probe the embedding model), `--max-requests=N` per key and model (default 40),
 * `--until-daily` (wait out per-minute limits to reach the per-day limit; can take hours), `--keys=N`.
 *
 * Notes: Plan 35 WP-10 step 0. Spends real free-tier quota on the keys in `.env.local`: run it yourself,
 * once, and read the printed summary. Output (quota IDs and counts only, never keys) goes to
 * `$EVAL_PRIVATE_DIR/quota/<UTC date>.json` when that is set, and to stdout. A script, not `src/`, so
 * it reads `process.env` directly.
 *
 * Used by: `pnpm eval:quota`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { probeKeyModel, summarizeProbe, type ProbeResult } from '@/services/eval/quota-probe';
import { getConfiguredGeminiKeys, type GeminiKeyEnvironment } from '@/services/llm/gemini-keys';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const keys = getConfiguredGeminiKeys(process.env as GeminiKeyEnvironment).slice(
    0,
    Number(arg('keys') ?? 99),
  );
  if (keys.length === 0) throw new Error('No GEMINI_API_KEY configured in .env.local');
  const models = (
    arg('models') ??
    `${process.env.LLM_CHAT_MODEL ?? 'gemini-3-flash-preview'},${process.env.LLM_BALANCED_MODEL ?? 'gemini-3-flash-preview'}`
  )
    .split(',')
    .filter((m, i, a) => m && a.indexOf(m) === i);
  const targets: { model: string; kind: 'generate' | 'embed' }[] = models.map((model) => ({
    model,
    kind: 'generate',
  }));
  if (flag('embedding'))
    targets.push({
      model: process.env.LLM_EMBEDDING_MODEL ?? 'gemini-embedding-001',
      kind: 'embed',
    });
  const maxRequests = Number(arg('max-requests') ?? 40);
  const results: { key: string; result: ProbeResult }[] = [];
  for (const key of keys)
    for (const t of targets) {
      const result = await probeKeyModel(
        { ...t, apiKey: key.apiKey, maxRequests, untilDaily: flag('until-daily') },
        { fetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now },
      );
      results.push({ key: key.name, result });
      process.stdout.write(`${key.name}\n${summarizeProbe(result).join('\n')}\n`);
    }
  const dir = process.env.EVAL_PRIVATE_DIR;
  if (dir) {
    const out = path.join(dir, 'quota', `${new Date().toISOString().slice(0, 10)}.json`);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(
      out,
      JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2) + '\n',
    );
    process.stdout.write(`Saved ${out}\n`);
  }
}

main().catch((e) => {
  process.stderr.write(`[eval:quota] ${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
