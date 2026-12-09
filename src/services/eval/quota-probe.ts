/**
 * Gemini free-tier quota probe: measures the request limits a key actually enforces.
 *
 * Contents: `parseQuotaError` (reads a 429 body), `probeKeyModel` (burst, then optional wait-and-continue
 * until a per-day limit is reported) and `summarizeProbe`.
 *
 * Notes: Plan 35 WP-10, D2 and D6. Documentation figures for the free tier change; this measures what
 * Google returns. It reports only what the API said: the quota ID, the quota value if present, the
 * retry delay, and how many requests succeeded before each 429. Tokens per minute is not probed
 * (requests are tiny), so a TPM limit is "not measured" unless Google names it in a 429. The probe sends
 * a fixed one-word prompt, never user data, and never records keys. The fetch and sleep functions are
 * injected so tests need no network. Each probe request counts against the key's real quota.
 *
 * Used by: `scripts/eval-quota-probe.ts` (`pnpm eval:quota`).
 */

export interface QuotaViolation {
  readonly quotaMetric: string | null;
  readonly quotaId: string | null;
  readonly quotaValue: string | null;
  readonly model: string | null;
}

export interface ParsedQuotaError {
  readonly violations: readonly QuotaViolation[];
  readonly retryDelaySeconds: number | null;
  /** True when a violation names a per-day quota. */
  readonly perDay: boolean;
  readonly perMinute: boolean;
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null;
const str = (v: unknown): string | null =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : null;

export function parseQuotaError(body: unknown): ParsedQuotaError {
  const details =
    isObject(body) && isObject(body.error) && Array.isArray(body.error.details)
      ? body.error.details
      : [];
  const violations: QuotaViolation[] = [];
  let retryDelaySeconds: number | null = null;
  for (const d of details) {
    if (!isObject(d)) continue;
    if (Array.isArray(d.violations)) {
      for (const v of d.violations) {
        if (!isObject(v)) continue;
        const dims = isObject(v.quotaDimensions) ? v.quotaDimensions : {};
        violations.push({
          quotaMetric: str(v.quotaMetric),
          quotaId: str(v.quotaId),
          quotaValue: str(v.quotaValue),
          model: str(dims.model),
        });
      }
    }
    const m = typeof d.retryDelay === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(d.retryDelay) : null;
    if (m) retryDelaySeconds = Math.ceil(Number(m[1]));
  }
  const ids = violations.map((v) => `${v.quotaId ?? ''} ${v.quotaMetric ?? ''}`.toLowerCase());
  return {
    violations,
    retryDelaySeconds,
    perDay: ids.some((s) => s.includes('perday')),
    perMinute: ids.some((s) => s.includes('perminute')),
  };
}

export interface ProbeEvent {
  /** Successful requests since the previous 429 (or the start). */
  readonly successesBefore: number;
  readonly elapsedMs: number;
  readonly error: ParsedQuotaError;
}

export interface ProbeResult {
  readonly model: string;
  readonly kind: 'generate' | 'embed';
  readonly totalRequests: number;
  readonly totalSuccesses: number;
  readonly otherFailures: readonly number[];
  readonly events: readonly ProbeEvent[];
  readonly stoppedBecause: 'per-day-limit' | 'max-requests' | 'non-quota-error' | 'burst-done';
}

export interface ProbeDeps {
  readonly fetch: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export interface ProbeOptions {
  readonly model: string;
  readonly kind: 'generate' | 'embed';
  readonly apiKey: string;
  /** Hard cap on requests sent for this key and model. */
  readonly maxRequests: number;
  /** After a per-minute 429, wait and continue, to find the per-day limit. */
  readonly untilDaily: boolean;
}

function request(opts: ProbeOptions) {
  const base = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const body =
    opts.kind === 'embed'
      ? { content: { parts: [{ text: 'quota probe' }] } }
      : {
          contents: [{ parts: [{ text: 'Reply with the single word: ok' }] }],
          generationConfig: {
            maxOutputTokens: 8,
            temperature: 0,
            thinkingConfig: { thinkingBudget: 0 },
          },
        };
  return {
    url: `${base}${opts.model}:${opts.kind === 'embed' ? 'embedContent' : 'generateContent'}`,
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    } satisfies RequestInit,
  };
}

export async function probeKeyModel(opts: ProbeOptions, deps: ProbeDeps): Promise<ProbeResult> {
  const events: ProbeEvent[] = [];
  const otherFailures: number[] = [];
  let total = 0;
  let ok = 0;
  let sinceLast = 0;
  let windowStart = deps.now();
  let stopped: ProbeResult['stoppedBecause'] = 'max-requests';
  while (total < opts.maxRequests) {
    const { url, init } = request(opts);
    const res = await deps.fetch(url, init);
    total += 1;
    if (res.ok) {
      ok += 1;
      sinceLast += 1;
      continue;
    }
    if (res.status !== 429) {
      otherFailures.push(res.status);
      stopped = 'non-quota-error';
      break;
    }
    const error = parseQuotaError(await res.json().catch(() => null));
    events.push({ successesBefore: sinceLast, elapsedMs: deps.now() - windowStart, error });
    if (error.perDay && !error.perMinute) {
      stopped = 'per-day-limit';
      break;
    }
    if (!opts.untilDaily) {
      stopped = 'burst-done';
      break;
    }
    await deps.sleep(((error.retryDelaySeconds ?? 60) + 1) * 1000);
    sinceLast = 0;
    windowStart = deps.now();
  }
  return {
    model: opts.model,
    kind: opts.kind,
    totalRequests: total,
    totalSuccesses: ok,
    otherFailures,
    events,
    stoppedBecause: stopped,
  };
}

/** One line per quota ID the API reported, with the largest success count seen before it. */
export function summarizeProbe(r: ProbeResult): string[] {
  const lines = [
    `${r.kind} ${r.model}: ${r.totalSuccesses} ok of ${r.totalRequests} sent, stopped: ${r.stoppedBecause}`,
  ];
  for (const e of r.events)
    for (const v of e.error.violations)
      lines.push(
        `  429 after ${e.successesBefore} ok in ${e.elapsedMs} ms: ${v.quotaId ?? 'unknown quota'}` +
          (v.quotaValue ? ` (value ${v.quotaValue})` : ' (value not reported)') +
          (e.error.retryDelaySeconds ? `, retry in ${e.error.retryDelaySeconds}s` : ''),
      );
  return lines;
}
