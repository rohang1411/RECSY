// @vitest-environment jsdom
/**
 * Tests for the offline service worker and its registration.
 *
 * Contents: registration, and how `public/sw.js` answers page loads and other requests.
 *
 * Notes: the worker file is run against fake worker globals.
 *
 * Used by: `pnpm test`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import React from 'react';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ServiceWorkerRegistration } from './ServiceWorkerRegistration';

type FetchEvent = {
  request: { mode: string };
  preloadResponse?: Promise<unknown>;
  respondWith: (response: Promise<unknown>) => void;
};

function loadWorker(fetch: () => Promise<unknown>) {
  const handlers: Record<string, (event: FetchEvent) => void> = {};
  const self = {
    addEventListener: (name: string, handler: (event: FetchEvent) => void) => {
      handlers[name] = handler;
    },
  };
  const caches = { match: async (url: string) => `cached:${url}` };
  const source = readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
  new Function('self', 'caches', 'fetch', source)(self, caches, fetch);
  return (mode: string, preloaded?: unknown) => {
    let answer: Promise<unknown> | undefined;
    handlers['fetch']!({
      request: { mode },
      preloadResponse: Promise.resolve(preloaded),
      respondWith: (response) => {
        answer = response;
      },
    });
    return answer;
  };
}

describe('offline service worker', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is registered by the layout component', () => {
    const register = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    render(<ServiceWorkerRegistration />);
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('loads pages from the network and falls back to the offline page', async () => {
    const online = loadWorker(async () => 'live');
    await expect(online('navigate')).resolves.toBe('live');
    await expect(online('navigate', 'preloaded')).resolves.toBe('preloaded');
    const offline = loadWorker(async () => {
      throw new TypeError('offline');
    });
    await expect(offline('navigate')).resolves.toBe('cached:/offline.html');
  });

  it('leaves every other request alone', () => {
    const request = loadWorker(async () => 'live');
    expect(request('cors')).toBeUndefined();
    expect(request('no-cors')).toBeUndefined();
  });
});
