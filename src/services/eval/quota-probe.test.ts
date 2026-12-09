/**
 * Tests for the Gemini quota probe.
 *
 * Contents: 429 body parsing, burst stop, wait-and-continue until a per-day limit, non-quota errors.
 *
 * Notes: fake fetch and sleep; no network and no key. The fake 429 bodies copy the documented shape of
 * Google's `google.rpc.QuotaFailure` and `RetryInfo` details, not any measured limit.
 *
 * Used by: `pnpm vitest run src/services/eval/quota-probe.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import {
  parseCompatQuotaError,
  parseQuotaError,
  pickRateLimitHeaders,
  probeKeyModel,
  summarizeProbe,
} from './quota-probe';

const quotaBody = (quotaId: string, retry = '12s') => ({
  error: {
    code: 429,
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
        violations: [
          { quotaMetric: 'm', quotaId, quotaValue: '7', quotaDimensions: { model: 'x' } },
        ],
      },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: retry },
    ],
  },
});
const resp = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const opts = {
  model: 'x',
  kind: 'generate',
  apiKey: 'k',
  maxRequests: 50,
  untilDaily: false,
} as const;

describe('parseQuotaError', () => {
  it('reads quota id, value, model, retry delay and window', () => {
    const p = parseQuotaError(
      quotaBody('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '41.2s'),
    );
    expect(p.violations[0]).toMatchObject({ quotaValue: '7', model: 'x' });
    expect(p.retryDelaySeconds).toBe(42);
    expect(p.perMinute).toBe(true);
    expect(p.perDay).toBe(false);
  });
  it('tolerates garbage', () => {
    expect(parseQuotaError(null).violations).toEqual([]);
    expect(parseQuotaError({ error: { details: 'x' } }).retryDelaySeconds).toBeNull();
  });
});

describe('probeKeyModel', () => {
  const clock = () => {
    let t = 0;
    return () => (t += 10);
  };
  it('counts successes before the first 429 and stops in burst mode', async () => {
    const queue = [resp(200), resp(200), resp(200), resp(429, quotaBody('XPerMinute'))];
    const r = await probeKeyModel(opts, {
      fetch: async () => queue.shift()!,
      sleep: async () => {},
      now: clock(),
    });
    expect(r.totalSuccesses).toBe(3);
    expect(r.events[0]!.successesBefore).toBe(3);
    expect(r.stoppedBecause).toBe('burst-done');
    expect(summarizeProbe(r).join('\n')).toContain('XPerMinute');
  });
  it('waits out per-minute limits and stops at the per-day limit', async () => {
    const slept: number[] = [];
    const queue = [
      resp(200),
      resp(429, quotaBody('XPerMinute', '5s')),
      resp(200),
      resp(200),
      resp(429, quotaBody('XPerDay', '3600s')),
    ];
    const r = await probeKeyModel(
      { ...opts, untilDaily: true },
      {
        fetch: async () => queue.shift()!,
        sleep: async (ms) => {
          slept.push(ms);
        },
        now: clock(),
      },
    );
    expect(slept).toEqual([6000]);
    expect(r.totalSuccesses).toBe(3);
    expect(r.stoppedBecause).toBe('per-day-limit');
  });
  it('stops on a non-quota error and respects maxRequests', async () => {
    const bad = await probeKeyModel(opts, {
      fetch: async () => resp(403),
      sleep: async () => {},
      now: clock(),
    });
    expect(bad.stoppedBecause).toBe('non-quota-error');
    expect(bad.otherFailures).toEqual([403]);
    const capped = await probeKeyModel(
      { ...opts, maxRequests: 2 },
      { fetch: async () => resp(200), sleep: async () => {}, now: clock() },
    );
    expect(capped.totalRequests).toBe(2);
    expect(capped.stoppedBecause).toBe('max-requests');
  });
});

describe('OpenAI-compatible providers', () => {
  const body = {
    error: {
      message:
        'Rate limit reached for model `m` in organization `org_secret` on requests per day (RPD): Limit 9, Used 9. Please try again in 1m26.4s.',
    },
  };
  it('reads the limit window and value without keeping the message', () => {
    const p = parseCompatQuotaError(body, new Headers());
    expect(p.perDay).toBe(true);
    expect(p.violations[0]).toMatchObject({ quotaValue: '9' });
    expect(p.violations[0]!.quotaId).toContain('requests per day');
    expect(JSON.stringify(p)).not.toContain('org_secret');
    expect(p.retryDelaySeconds).toBe(87);
  });
  it('prefers the retry-after header', () => {
    const p = parseCompatQuotaError(body, new Headers({ 'retry-after': '30' }));
    expect(p.retryDelaySeconds).toBe(30);
  });
  it('keeps only rate-limit headers', () => {
    const h = pickRateLimitHeaders(
      new Headers({
        'x-ratelimit-limit-requests': '30',
        authorization: 'secret',
        'content-type': 'x',
      }),
    );
    expect(h).toEqual({ 'x-ratelimit-limit-requests': '30' });
  });
  it('probes a chat endpoint with a bearer key', async () => {
    const seen: string[] = [];
    const queue = [
      new Response('{}', { status: 200, headers: { 'x-ratelimit-limit-requests': '30' } }),
      new Response(JSON.stringify(body), { status: 429 }),
    ];
    const r = await probeKeyModel(
      {
        model: 'm',
        kind: 'chat',
        baseUrl: 'https://x.test/v1/',
        apiKey: 'k',
        maxRequests: 9,
        untilDaily: false,
      },
      {
        fetch: async (url, init) => {
          seen.push(`${String(url)} ${(init?.headers as Record<string, string>).authorization}`);
          return queue.shift()!;
        },
        sleep: async () => {},
        now: () => 0,
      },
    );
    expect(seen[0]).toBe('https://x.test/v1/chat/completions Bearer k');
    expect(r.rateLimitHeaders).toEqual({ 'x-ratelimit-limit-requests': '30' });
    expect(r.stoppedBecause).toBe('per-day-limit');
  });
});
