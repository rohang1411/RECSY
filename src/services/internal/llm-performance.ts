/**
 * Latency, first-token time and cost per model call, from recorded usage events (Plan 35 WP-31).
 *
 * Purpose: show, on the command center, how long calls take and what they would cost at list price, per feature, from
 *   rows the gateway already writes to `llm_usage_events`. Nothing here is estimated: a call without a recorded
 *   latency, first-token time or price is counted as missing, not filled in.
 * Contents: `summarizeLlmPerformance` (pure), `loadLlmPerformance` (database read), `percentile`.
 * Notes: cost is the list-price equivalent from `metering/pricing.ts` (versioned). On the free tier the real bill is
 *   zero. Calls on a model missing from the price table are counted in `unpricedCalls` and left out of the cost
 *   figures. First-token time is recorded for streamed calls only. "Per answer" is per call of the answer feature,
 *   because one answer is one streamed call (the optional support check is its own feature row).
 * Used by: src/app/internal/command-center/page.tsx, src/app/internal/pipeline/_components/llm-performance.tsx.
 */
import { sql } from 'drizzle-orm';

import { getDb } from '@/services/db/client';

export interface LlmEventSample {
  readonly area: string;
  readonly feature: string | null;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number | null;
  readonly cached: boolean;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface LlmPerformanceRow {
  readonly area: string;
  readonly feature: string;
  readonly calls: number;
  readonly latencyP50Ms: number | null;
  readonly latencyP95Ms: number | null;
  /** Streamed calls with a recorded first-token time. */
  readonly ttftSamples: number;
  readonly ttftP50Ms: number | null;
  readonly ttftP95Ms: number | null;
  readonly meanInputTokens: number;
  readonly meanOutputTokens: number;
  readonly pricedCalls: number;
  readonly unpricedCalls: number;
  readonly meanCostMicros: number | null;
  readonly totalCostMicros: number;
}

/** Nearest-rank percentile, `p` in (0, 1]. Null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Groups samples by area and feature and summarises them. Cache hits are left out: they cost no model call. */
export function summarizeLlmPerformance(samples: readonly LlmEventSample[]): LlmPerformanceRow[] {
  const groups = new Map<string, LlmEventSample[]>();
  for (const sample of samples) {
    if (sample.cached) continue;
    const key = `${sample.area}\u0000${sample.feature ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), sample]);
  }
  const rows: LlmPerformanceRow[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const latencies = group.flatMap((s) => (s.latencyMs === null ? [] : [s.latencyMs]));
    const ttfts = group.flatMap((s) => {
      const t = num(s.metadata.ttftMs);
      return t === null ? [] : [t];
    });
    const costs = group.flatMap((s) => {
      const c = num(s.metadata.costMicros);
      return c === null ? [] : [c];
    });
    const total = costs.reduce((a, b) => a + b, 0);
    rows.push({
      area: first.area,
      feature: first.feature ?? '(none)',
      calls: group.length,
      latencyP50Ms: percentile(latencies, 0.5),
      latencyP95Ms: percentile(latencies, 0.95),
      ttftSamples: ttfts.length,
      ttftP50Ms: percentile(ttfts, 0.5),
      ttftP95Ms: percentile(ttfts, 0.95),
      meanInputTokens: Math.round(group.reduce((a, s) => a + s.inputTokens, 0) / group.length),
      meanOutputTokens: Math.round(group.reduce((a, s) => a + s.outputTokens, 0) / group.length),
      pricedCalls: costs.length,
      unpricedCalls: group.length - costs.length,
      meanCostMicros: costs.length > 0 ? Math.round(total / costs.length) : null,
      totalCostMicros: total,
    });
  }
  return rows.sort((a, b) => b.calls - a.calls);
}

interface EventRow {
  readonly area: string;
  readonly feature: string | null;
  readonly model: string;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly latency_ms: number | null;
  readonly cached: boolean;
  readonly metadata: Record<string, unknown> | null;
}

/** Reads up to `limit` of the newest events in the window and summarises them. Needs `DATABASE_URL`. */
export async function loadLlmPerformance(
  days = 7,
  limit = 20_000,
): Promise<{ readonly rows: LlmPerformanceRow[]; readonly events: number; readonly days: number }> {
  const result = (await getDb().execute(sql`
    select usage_area as area, usage_feature as feature, model, input_tokens, output_tokens,
           latency_ms, cached, metadata
    from llm_usage_events
    where created_at >= now() - make_interval(days => ${days}) and error_code is null
    order by created_at desc
    limit ${limit}
  `)) as unknown as EventRow[];
  const samples: LlmEventSample[] = result.map((r) => ({
    area: r.area,
    feature: r.feature,
    model: r.model,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    latencyMs: r.latency_ms,
    cached: r.cached,
    metadata: r.metadata ?? {},
  }));
  return { rows: summarizeLlmPerformance(samples), events: samples.length, days };
}
