/**
 * Polite HTTP layer for ingestion adapters.
 *
 * Every adapter that reaches the network goes through `PoliteHttp.fetch()`.
 * Doing so gives us five things ad-hoc `fetch()` calls can't:
 *
 *   1. Per-host rate limiting (via `rate-limit.ts`), shared across GitHub
 *      Actions shards through `rate_limit_state`.
 *   2. One User-Agent that names the bot. It never poses as a browser.
 *   3. robots.txt respect (RFC 9309: the most specific rule wins, `*` and `$` work), cached per host for 24h.
 *      Denied URLs throw `NotFoundError` so the orchestrator skips them. A robots.txt that cannot be read
 *      (server error, network) stops the fetch for now rather than counting as permission.
 *   4. Honoring `Retry-After` headers on 429/503 instead of naive retries.
 *   5. Timeout + retry with exponential backoff via `p-retry`.
 *
 * Scope discipline (non-negotiable): GET only, public URLs only, no auth
 * flows, no login-wall bypasses. Legal rationale is in ADR 0014.
 */
import pRetry, { AbortError } from 'p-retry';

import { env } from '@/env';
import { IntegrationError, NotFoundError } from '@/lib/errors';
import { logger } from '@/services/logger';

import {
  makeDbLimiter,
  makeInMemoryLimiter,
  normalizeHost,
  type RateLimiter,
  type RateLimiterOptions,
} from './rate-limit';
import type { Db } from './writer';

/** Sent with every request. No contact address until the owner chooses one to publish. */
export const BOT_USER_AGENT = 'RECSYBot/1.0';

/** The contract adapters depend on. */
export interface PoliteHttp {
  /**
   * Polite GET with rate limiting, robots.txt respect, and
   * retries. Throws:
   *   - `NotFoundError` for 404 or robots-disallowed URLs (skip, don't retry).
   *   - `IntegrationError` for any other non-2xx after retries (retry next run).
   */
  get(url: string, opts?: HttpGetOptions): Promise<HttpResponse>;
  /**
   * True when robots.txt for the host allows GETting this URL with our UA.
   * Cached per host for 24h in the domain profile.
   */
  isAllowed(url: string): Promise<boolean>;
}

export interface HttpGetOptions {
  /** Override default timeout (20s). */
  readonly timeoutMs?: number;
  /** Additional request headers. `User-Agent`/`Accept-*` are supplied by default. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Bypass robots.txt check — reserved for robots.txt fetches themselves. */
  readonly bypassRobots?: boolean;
  /** Override retry count (default 3). */
  readonly retries?: number;
  /** Accept non-HTML bodies (e.g. XML for RSS). Default `text/html,application/xhtml+xml,application/xml`. */
  readonly accept?: string;
}

export interface HttpResponse {
  readonly url: string;
  readonly status: number;
  readonly body: string;
  readonly headers: Headers;
}

export interface PoliteHttpOptions {
  /** Optional DB — when supplied, limiter state is shared across shards. */
  readonly db?: Db;
  /** Per-host rate limit config (ms). If omitted, we use built-in defaults. */
  readonly rateLimitOptions?: RateLimiterOptions;
  /** For testing: override `fetch`. */
  readonly fetchImpl?: typeof fetch;
}

/** Default built-in politeness (matches the plan and `domain_profiles` seed). */
export const DEFAULT_RATE_LIMIT_OPTIONS: RateLimiterOptions = {
  defaultMs: 3_000,
  perHostMs: new Map([
    ['gsmarena.com', 4_000],
    ['reddit.com', 2_000],
    ['youtube.com', 1_000],
    ['www.youtube.com', 1_000],
  ]),
  jitter: 0.4,
};

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

export interface RobotsRule {
  readonly allow: boolean;
  readonly path: string;
}

interface RobotsRecord {
  /** Null when robots.txt could not be read. */
  readonly rules: readonly RobotsRule[] | null;
  readonly expiresAt: number;
}

export function makePoliteHttp(opts: PoliteHttpOptions = {}): PoliteHttp {
  const log = logger.child({ component: 'ingest.http' });
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const rateLimitOptions = opts.rateLimitOptions ?? DEFAULT_RATE_LIMIT_OPTIONS;
  const limiter: RateLimiter = opts.db
    ? makeDbLimiter(opts.db, rateLimitOptions)
    : makeInMemoryLimiter(rateLimitOptions);

  // In-process, so a single cron run does not fetch robots.txt once per page.
  const robotsCache = new Map<string, RobotsRecord>();
  const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000;
  const ROBOTS_RETRY_MS = 5 * 60 * 1000;

  async function fetchRobots(host: string): Promise<RobotsRecord> {
    const cached = robotsCache.get(host);
    if (cached && Date.now() < cached.expiresAt) return cached;

    let rules: RobotsRule[] | null = null;
    try {
      await limiter.acquire(host);
      const res = await fetchImpl(`https://${host}/robots.txt`, {
        method: 'GET',
        headers: { 'User-Agent': BOT_USER_AGENT, Accept: 'text/plain, */*;q=0.8' },
        redirect: 'follow',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) rules = parseRobots(await res.text());
      // No robots.txt means anything may be fetched (RFC 9309). A server error or "slow down" does not.
      else if (res.status < 500 && res.status !== 429) rules = [];
    } catch (err) {
      log.warn(
        { host, err: err instanceof Error ? err.message : String(err) },
        'robots.txt fetch failed',
      );
    }
    const record: RobotsRecord = {
      rules,
      expiresAt: Date.now() + (rules ? ROBOTS_TTL_MS : ROBOTS_RETRY_MS),
    };
    robotsCache.set(host, record);
    return record;
  }

  /** Null when robots.txt could not be read, so the answer is not yet known. */
  async function robotsVerdict(url: string): Promise<boolean | null> {
    const parsed = safeUrl(url);
    if (!parsed) return false;
    const { rules } = await fetchRobots(normalizeHost(parsed.host));
    if (!rules) return null;
    return robotsAllows(rules, parsed.pathname + (parsed.search ?? ''));
  }

  async function isAllowed(url: string): Promise<boolean> {
    return (await robotsVerdict(url)) === true;
  }

  return {
    async get(url, options = {}) {
      const parsed = safeUrl(url);
      if (!parsed) {
        throw new NotFoundError(`invalid URL: ${url}`, { url });
      }
      const host = normalizeHost(parsed.host);

      if (!options.bypassRobots && !env.IGNORE_ROBOTS) {
        const allowed = await robotsVerdict(url);
        if (allowed === null) {
          throw new IntegrationError('robots.txt unavailable', { url, host });
        }
        if (!allowed) {
          throw new NotFoundError('robots.txt disallowed', { url, host });
        }
      }

      const retries = options.retries ?? 3;
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

      return await pRetry(
        async () => {
          await limiter.acquire(host);
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const res = await fetchImpl(url, {
              method: 'GET',
              headers: {
                'User-Agent': BOT_USER_AGENT,
                Accept: options.accept ?? DEFAULT_ACCEPT,
                'Accept-Language': 'en;q=0.9',
                ...(options.headers ?? {}),
              },
              redirect: 'follow',
              signal: controller.signal,
            });

            if (res.status === 404 || res.status === 410) {
              // Permanent — don't retry.
              throw new AbortError(new NotFoundError(`HTTP ${res.status} ${url}`, { url }));
            }
            if (res.status === 429 || res.status === 503) {
              // Honour Retry-After when present.
              const ra = res.headers.get('retry-after');
              const waitMs = parseRetryAfter(ra);
              if (waitMs > 0) {
                await new Promise((r) => setTimeout(r, Math.min(waitMs, 30_000)));
              }
              throw new IntegrationError(`HTTP ${res.status} ${url}`, {
                url,
                retryAfter: ra,
              });
            }
            if (!res.ok) {
              const failure = new IntegrationError(`HTTP ${res.status} ${url}`, {
                url,
                status: res.status,
              });
              // Refused is refused: asking again within seconds only adds load. 408 is a timeout.
              if (res.status < 500 && res.status !== 408) throw new AbortError(failure);
              throw failure;
            }
            const body = await res.text();
            return { url, status: res.status, body, headers: res.headers } satisfies HttpResponse;
          } finally {
            clearTimeout(timeout);
          }
        },
        {
          retries,
          minTimeout: 1_000,
          factor: 2,
          randomize: true,
          onFailedAttempt: (err) => {
            log.warn(
              { url, attempt: err.attemptNumber, err: err.error.message },
              'http get failed; will retry',
            );
          },
        },
      );
    },
    isAllowed,
  };
}

/**
 * The rules of a robots.txt that apply to us: those of the groups naming RECSYBot, or of the `*` groups when none
 * does. Consecutive `User-agent` lines share one group.
 */
export function parseRobots(text: string): RobotsRule[] {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let takingAgents = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (!takingAgents) groups.push({ agents: [], rules: [] });
      takingAgents = true;
      groups.at(-1)!.agents.push(value.toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      takingAgents = false;
      // An empty value restricts nothing.
      if (value) groups.at(-1)?.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const named = groups.filter((g) => g.agents.some((agent) => agent.startsWith('recsybot')));
  const ours = named.length > 0 ? named : groups.filter((g) => g.agents.includes('*'));
  return ours.flatMap((g) => g.rules);
}

/** The longest matching rule decides; `Allow` wins a tie; no match means allowed. */
export function robotsAllows(rules: readonly RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!robotsPattern(rule.path).test(path)) continue;
    const longer = !best || rule.path.length > best.path.length;
    if (longer || (rule.path.length === best!.path.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}

function robotsPattern(rule: string): RegExp {
  const anchored = rule.endsWith('$');
  const body = (anchored ? rule.slice(0, -1) : rule)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

function parseRetryAfter(header: string | null): number {
  if (!header) return 0;
  // Numeric seconds.
  const n = Number(header);
  if (Number.isFinite(n) && n >= 0) return Math.floor(n * 1_000);
  // HTTP-date.
  const ms = Date.parse(header);
  if (Number.isFinite(ms)) {
    const delta = ms - Date.now();
    return delta > 0 ? delta : 0;
  }
  return 0;
}

function safeUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
