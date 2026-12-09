#!/usr/bin/env tsx
/**
 * Measure the Gemini free-tier request limits for the configured key pool.
 *
 * Contents: CLI for `pnpm eval:quota`. Flags: `--models=a,b` (default: chat and balanced models),
 * `--embedding` (also probe the embedding model), `--max-requests=N` per key and model (default 40),
 * `--until-daily` (wait out per-minute limits to reach the per-day limit; can take hours), `--keys=N`,
 * `--provider=gemini|nim|groq` (default gemini; nim and groq use `NVIDIA_NIM_API_KEY` / `GROQ_API_KEY`).
 * For nim, `--models` takes name fragments such as `deepseek-v4.1-flash,nemotron-3-ultra`, matched against the
 * provider's model list; the resolved IDs are printed.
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

const COMPAT = {
  nim: { base: 'https://integrate.api.nvidia.com/v1', env: 'NVIDIA_NIM_API_KEY' },
  groq: { base: 'https://api.groq.com/openai/v1', env: 'GROQ_API_KEY' },
} as const;

async function probeCompat(provider: keyof typeof COMPAT) {
  const { base, env } = COMPAT[provider];
  const apiKey = process.env[env]?.trim();
  if (!apiKey) throw new Error(`No ${env} configured in .env.local`);
  const fragments = (arg('models') ?? '').split(',').filter(Boolean);
  if (fragments.length === 0) throw new Error('Pass --models=<name fragments>');
  const listed = (await (
    await fetch(`${base}/models`, { headers: { authorization: `Bearer ${apiKey}` } })
  ).json()) as {
    data?: { id: string }[];
  };
  const ids = (listed.data ?? []).map((m) => m.id);
  const maxRequests = Number(arg('max-requests') ?? 40);
  const results: { key: string; result: ProbeResult }[] = [];
  for (const fragment of fragments) {
    const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matches = ids.filter((id) => squash(id).includes(squash(fragment)));
    if (matches.length === 0) {
      const word = fragment.split(/[^a-zA-Z0-9]/)[0]!.toLowerCase();
      const near = ids.filter((id) => id.toLowerCase().includes(word)).slice(0, 15);
      process.stdout.write(
        `${provider}: no listed model matches "${fragment}". Listed models containing "${word}": ${near.join(', ') || 'none'}\n`,
      );
      continue;
    }
    const model = matches[0]!;
    process.stdout.write(`${provider}: "${fragment}" -> ${model} (${matches.length} match(es))\n`);
    const result = await probeKeyModel(
      { model, kind: 'chat', baseUrl: base, apiKey, maxRequests, untilDaily: flag('until-daily') },
      { fetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now },
    );
    results.push({ key: env, result });
    process.stdout.write(`${summarizeProbe(result).join('\n')}\n`);
  }
  return results;
}

async function main() {
  const provider = (arg('provider') ?? 'gemini') as 'gemini' | keyof typeof COMPAT;
  if (provider !== 'gemini') return save(provider, await probeCompat(provider));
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
  save(provider, results);
}

function save(provider: string, results: { key: string; result: ProbeResult }[]) {
  const dir = process.env.EVAL_PRIVATE_DIR;
  if (dir) {
    const out = path.join(
      dir,
      'quota',
      `${new Date().toISOString().slice(0, 10)}-${provider}.json`,
    );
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
