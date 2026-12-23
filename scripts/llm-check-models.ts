#!/usr/bin/env tsx
/**
 * Reports model ids in the routing pools that their provider no longer serves.
 *
 * Contents: one model-list request per provider that has a key, compared with the configured pools.
 *
 * Notes: listing models spends no quota and prints ids only, never a key. A provider without a key is reported as
 * not checked. A retired id does not fail loudly in production: the router falls through to the next candidate, so
 * run this when a provider announces a retirement and now and then besides.
 *
 * Used by: `pnpm llm:check-models`.
 */
import { env } from '@/env';
import { findUnservedModels, type ModelListing } from '@/services/llm/gateway/model-check';
import { tierModelPool } from '@/services/llm/gateway/task-profiles';

const SOURCES = [
  {
    providerId: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
    key: env.GEMINI_API_KEY,
  },
  { providerId: 'groq', url: 'https://api.groq.com/openai/v1/models', key: env.GROQ_API_KEY },
  {
    providerId: 'nvidia',
    url: 'https://integrate.api.nvidia.com/v1/models',
    key: env.NVIDIA_NIM_API_KEY,
  },
] as const;

async function listModels(source: (typeof SOURCES)[number]): Promise<ModelListing> {
  if (!source.key) return { providerId: source.providerId, ids: null };
  const headers: Record<string, string> =
    source.providerId === 'gemini'
      ? { 'x-goog-api-key': source.key }
      : { authorization: `Bearer ${source.key}` };
  const response = await fetch(source.url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) return { providerId: source.providerId, ids: null };
  const body = (await response.json()) as {
    data?: Array<{ id: string }>;
    models?: Array<{ name: string }>;
  };
  const ids = body.data
    ? body.data.map((m) => m.id)
    : (body.models ?? []).map((m) => m.name.replace(/^models\//, ''));
  return { providerId: source.providerId, ids };
}

async function main() {
  const candidates = (['fast', 'balanced', 'reasoning'] as const).flatMap((tier) =>
    tierModelPool(tier),
  );
  const report = findUnservedModels(candidates, await Promise.all(SOURCES.map(listModels)));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exitCode = report.unserved.length > 0 ? 1 : 0;
}

main().catch((error: unknown) => {
  process.stderr.write(`[llm:check-models] ${(error as Error).message}\n`);
  process.exit(1);
});
