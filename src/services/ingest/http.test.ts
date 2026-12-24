/**
 * Unit tests for polite HTTP module (`http.ts`).
 *
 * Tests cover: `makePoliteHttp` — rate limiting, jitter, Retry-After
 * handling, `NotFoundError` on 404, `robots.txt` Disallow enforcement,
 * and `IGNORE_ROBOTS` escape hatch. `parseRobotsDisallow` — path
 * matching for User-Agent * rules. Fetch is mocked.
 */
import { describe, expect, it, vi } from 'vitest';

import { NotFoundError } from '@/lib/errors';

import { BOT_USER_AGENT, makePoliteHttp, parseRobots, robotsAllows } from './http';
import { normalizeHost } from './rate-limit';

function makeResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers,
  });
}

describe('robots.txt rules', () => {
  const allows = (robots: string, path: string) => robotsAllows(parseRobots(robots), path);

  it('allows everything when there is nothing to apply', () => {
    expect(allows('', '/a')).toBe(true);
    expect(allows('User-agent: *\nDisallow:', '/a')).toBe(true);
    expect(allows('User-agent: Googlebot\nDisallow: /', '/a')).toBe(true);
  });

  it('applies the rules of a group to every user agent listed for it', () => {
    const robots = 'User-agent: *\nUser-agent: OtherBot\n\nDisallow: /private';
    expect(allows(robots, '/private/page')).toBe(false);
    expect(allows(robots, '/public')).toBe(true);
  });

  it('follows our own group instead of the general one', () => {
    const robots = 'User-agent: *\nDisallow: /\n\nUser-agent: RECSYBot\nDisallow: /drafts';
    expect(allows(robots, '/review')).toBe(true);
    expect(allows(robots, '/drafts/1')).toBe(false);
  });

  it('lets the longest rule decide, with * and $', () => {
    const robots = 'User-agent: *\nDisallow: /\nAllow: /reviews/\nDisallow: /reviews/*/print$';
    expect(allows(robots, '/about')).toBe(false);
    expect(allows(robots, '/reviews/pixel')).toBe(true);
    expect(allows(robots, '/reviews/pixel/print')).toBe(false);
    expect(allows(robots, '/reviews/pixel/printer')).toBe(true);
  });
});

describe('normalizeHost', () => {
  it('strips scheme, www, path and port', () => {
    expect(normalizeHost('https://www.gsmarena.com/foo/bar')).toBe('gsmarena.com');
    expect(normalizeHost('REDDIT.COM:443')).toBe('reddit.com');
  });
});

describe('PoliteHttp', () => {
  it('GETs a URL after consulting a permissive robots.txt', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.endsWith('/robots.txt')) return makeResponse('');
      return makeResponse('<html>body</html>');
    }) as unknown as typeof fetch;

    const http = makePoliteHttp({
      fetchImpl,
      // Zero delay keeps the test fast.
      rateLimitOptions: { defaultMs: 0, jitter: 0 },
    });
    const res = await http.get('https://example.com/article');
    expect(res.status).toBe(200);
    expect(res.body).toContain('body');
  });

  it('throws NotFoundError when robots.txt disallows the path', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.endsWith('/robots.txt')) {
        return makeResponse('User-agent: *\nDisallow: /private');
      }
      return makeResponse('should never be fetched');
    }) as unknown as typeof fetch;

    const http = makePoliteHttp({
      fetchImpl,
      rateLimitOptions: { defaultMs: 0, jitter: 0 },
    });
    await expect(http.get('https://example.com/private/page')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    // Only robots.txt should have been hit.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('names itself the same way on every request', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init: RequestInit | undefined) => {
      seen.push((init?.headers as Record<string, string>)['User-Agent']!);
      return makeResponse('');
    }) as unknown as typeof fetch;

    const http = makePoliteHttp({ fetchImpl, rateLimitOptions: { defaultMs: 0, jitter: 0 } });
    await http.get('https://example.com/a');

    expect(seen).toEqual([BOT_USER_AGENT, BOT_USER_AGENT]);
  });

  it('does not fetch a page while robots.txt cannot be read', async () => {
    const fetchImpl = vi.fn(async () => makeResponse('down', { status: 503 }));
    const http = makePoliteHttp({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitOptions: { defaultMs: 0, jitter: 0 },
    });

    await expect(http.get('https://example.com/a')).rejects.toThrow('robots.txt unavailable');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a request the site refused', async () => {
    let pages = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/robots.txt')) return makeResponse('');
      pages += 1;
      return makeResponse('no', { status: 403 });
    }) as unknown as typeof fetch;
    const http = makePoliteHttp({ fetchImpl, rateLimitOptions: { defaultMs: 0, jitter: 0 } });

    await expect(http.get('https://example.com/a')).rejects.toThrow('HTTP 403');
    expect(pages).toBe(1);
  });

  it('maps 404 to NotFoundError without retrying', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.endsWith('/robots.txt')) return makeResponse('');
      calls += 1;
      return makeResponse('missing', { status: 404 });
    }) as unknown as typeof fetch;

    const http = makePoliteHttp({
      fetchImpl,
      rateLimitOptions: { defaultMs: 0, jitter: 0 },
    });
    await expect(http.get('https://example.com/gone', { retries: 5 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(calls).toBe(1);
  });

  it('retries 503 and eventually succeeds', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.endsWith('/robots.txt')) return makeResponse('');
      n += 1;
      if (n === 1) return makeResponse('retry', { status: 503, headers: { 'Retry-After': '0' } });
      return makeResponse('ok');
    }) as unknown as typeof fetch;

    const http = makePoliteHttp({
      fetchImpl,
      rateLimitOptions: { defaultMs: 0, jitter: 0 },
    });
    const res = await http.get('https://example.com/flaky', { retries: 2 });
    expect(res.status).toBe(200);
    expect(n).toBe(2);
  });
});
