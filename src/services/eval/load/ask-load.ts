/**
 * Measurement and SLO verdict for an HTTP load test of `/api/ask` (Plan 35 WP-32).
 *
 * Purpose: turn what a load script saw (per request: status, first text, end of stream) into numbers and a verdict,
 *   so the arithmetic is tested and the script only does I/O.
 * Contents: `readAskStream`, `summarizeLoad`, `evaluateSlo`, `parseServerTiming`, types `LoadSample`, `LoadSummary`, `Slo`.
 * Notes: pure. Time to first token is the first NDJSON `delta` event, as the browser sees it. A 429 is a rate limit,
 *   not a failure of the service: it is counted apart and left out of the error rate, but a run where too many
 *   requests were limited is "unmeasurable", never a pass. A verdict also needs enough successful samples, because a
 *   p95 over a handful of requests is not a percentile. SLO values come from `fixtures/load/slo.json` and are the
 *   owner's to set.
 * Used by: `scripts/load-ask.ts`.
 */

export interface LoadSample {
  /** HTTP status, or null when the request never got a response. */
  readonly status: number | null;
  readonly ttftMs: number | null;
  readonly totalMs: number | null;
  /** The stream ended with a `done` event. */
  readonly completed: boolean;
  /** The stream carried an `error` event. */
  readonly streamError: boolean;
  /** `Server-Timing` stage durations in ms, when the server sent them. */
  readonly stages?: Readonly<Record<string, number>>;
}

export interface Slo {
  readonly ttftP95Ms: number;
  /** Largest acceptable share of failed requests, 0..1. */
  readonly errorRate: number;
  /** Fewest successful requests that make a verdict meaningful. */
  readonly minSuccesses: number;
  /** Largest share of rate-limited requests before the run says nothing about the service. */
  readonly maxRateLimitedShare: number;
}

export interface LoadSummary {
  readonly requests: number;
  readonly succeeded: number;
  readonly rateLimited: number;
  /** Network failures, 5xx, other non-2xx, streams that never completed or carried an error event. */
  readonly failed: number;
  readonly errorRate: number | null;
  readonly ttftP50Ms: number | null;
  readonly ttftP95Ms: number | null;
  readonly totalP50Ms: number | null;
  readonly totalP95Ms: number | null;
  /** p95 of each `Server-Timing` stage, largest first. */
  readonly stageP95Ms: ReadonlyArray<{ readonly stage: string; readonly p95Ms: number }>;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

/** `Server-Timing: db;dur=12.5, llm;dur=900` as `{ db: 12.5, llm: 900 }`. */
export function parseServerTiming(header: string | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!header) return out;
  for (const entry of header.split(',')) {
    const [name, ...params] = entry.trim().split(';');
    if (!name) continue;
    for (const p of params) {
      const [k, v] = p.trim().split('=');
      const n = v === undefined ? NaN : Number.parseFloat(v);
      if (k === 'dur' && Number.isFinite(n)) out[name.trim()] = n;
    }
  }
  return out;
}

/**
 * Reads an NDJSON stream of timed text chunks and reports when the first `delta` and the `done` event arrived.
 * `atMs` is time since the request started. Partial lines carry over between chunks.
 */
export async function readAskStream(
  chunks: AsyncIterable<{ readonly text: string; readonly atMs: number }>,
): Promise<{
  ttftMs: number | null;
  totalMs: number | null;
  completed: boolean;
  streamError: boolean;
}> {
  let ttftMs: number | null = null;
  let totalMs: number | null = null;
  let completed = false;
  let streamError = false;
  let buffer = '';
  let lastAt = 0;
  const handle = (line: string, atMs: number) => {
    if (!line.trim()) return;
    let event: { type?: unknown };
    try {
      event = JSON.parse(line) as { type?: unknown };
    } catch {
      return;
    }
    if (event.type === 'delta' && ttftMs === null) ttftMs = atMs;
    if (event.type === 'done') {
      completed = true;
      totalMs = atMs;
    }
    if (event.type === 'error') streamError = true;
  };
  for await (const chunk of chunks) {
    lastAt = chunk.atMs;
    buffer += chunk.text;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) handle(line, chunk.atMs);
  }
  handle(buffer, lastAt);
  return { ttftMs, totalMs, completed, streamError };
}

function isSuccess(s: LoadSample): boolean {
  return s.status !== null && s.status >= 200 && s.status < 300 && s.completed && !s.streamError;
}

export function summarizeLoad(samples: readonly LoadSample[]): LoadSummary {
  const rateLimited = samples.filter((s) => s.status === 429).length;
  const counted = samples.filter((s) => s.status !== 429);
  const ok = counted.filter(isSuccess);
  const failed = counted.length - ok.length;
  const stageValues = new Map<string, number[]>();
  for (const s of ok)
    for (const [k, v] of Object.entries(s.stages ?? {}))
      stageValues.set(k, [...(stageValues.get(k) ?? []), v]);
  return {
    requests: samples.length,
    succeeded: ok.length,
    rateLimited,
    failed,
    errorRate: counted.length === 0 ? null : failed / counted.length,
    ttftP50Ms: percentile(
      ok.flatMap((s) => (s.ttftMs === null ? [] : [s.ttftMs])),
      0.5,
    ),
    ttftP95Ms: percentile(
      ok.flatMap((s) => (s.ttftMs === null ? [] : [s.ttftMs])),
      0.95,
    ),
    totalP50Ms: percentile(
      ok.flatMap((s) => (s.totalMs === null ? [] : [s.totalMs])),
      0.5,
    ),
    totalP95Ms: percentile(
      ok.flatMap((s) => (s.totalMs === null ? [] : [s.totalMs])),
      0.95,
    ),
    stageP95Ms: [...stageValues.entries()]
      .map(([stage, values]) => ({ stage, p95Ms: percentile(values, 0.95)! }))
      .sort((a, b) => b.p95Ms - a.p95Ms),
  };
}

export type SloVerdict =
  | { readonly verdict: 'pass'; readonly reasons: readonly string[] }
  | { readonly verdict: 'fail'; readonly reasons: readonly string[] }
  | { readonly verdict: 'unmeasurable'; readonly reasons: readonly string[] };

/** pass only when measured and within both limits; unmeasurable is never reported as a pass. */
export function evaluateSlo(summary: LoadSummary, slo: Slo): SloVerdict {
  const unmeasurable: string[] = [];
  if (summary.succeeded < slo.minSuccesses)
    unmeasurable.push(
      `only ${summary.succeeded} successful request(s); at least ${slo.minSuccesses} are needed`,
    );
  if (summary.requests > 0 && summary.rateLimited / summary.requests > slo.maxRateLimitedShare)
    unmeasurable.push(
      `${summary.rateLimited} of ${summary.requests} requests were rate limited (429), more than the allowed share`,
    );
  if (unmeasurable.length > 0) return { verdict: 'unmeasurable', reasons: unmeasurable };

  const failures: string[] = [];
  if (summary.ttftP95Ms === null) failures.push('no first-token time was recorded');
  else if (summary.ttftP95Ms > slo.ttftP95Ms)
    failures.push(
      `first-token p95 ${Math.round(summary.ttftP95Ms)} ms is above ${slo.ttftP95Ms} ms`,
    );
  if (summary.errorRate !== null && summary.errorRate > slo.errorRate)
    failures.push(
      `error rate ${(summary.errorRate * 100).toFixed(1)}% is above ${(slo.errorRate * 100).toFixed(1)}%`,
    );
  return failures.length > 0
    ? { verdict: 'fail', reasons: failures }
    : { verdict: 'pass', reasons: [] };
}
