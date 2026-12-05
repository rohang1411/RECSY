// Vitest does not auto-load `.env.local` like Next.js does. Provide harmless
// placeholder values for anything `src/env.ts` marks required so that modules
// which transitively import `@/env` (e.g. `@/services/logger`) can be loaded
// inside unit tests without the developer needing a full .env.local.
//
// Real secrets still come from process.env when the test harness is invoked
// with them already set (CI, integration runs) — we only fill GAPS.
const TEST_ENV_DEFAULTS: Record<string, string> = {
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  GEMINI_API_KEY: 'test-gemini-key',
  NODE_ENV: 'development',
  QUOTA_MODE: 'off',
};
for (const [k, v] of Object.entries(TEST_ENV_DEFAULTS)) {
  // eslint-disable-next-line no-restricted-syntax -- test bootstrap must seed process env before @/env import
  if (!process.env[k]) process.env[k] = v;
}
// Vitest defaults NODE_ENV to 'test', but our env schema only accepts
// development/preview/production. Override without mutating the reference.
// eslint-disable-next-line no-restricted-syntax -- test bootstrap override before @/env import
if (process.env.NODE_ENV === 'test') {
  // eslint-disable-next-line no-restricted-syntax -- test bootstrap override before @/env import
  Object.assign(process.env, { NODE_ENV: 'development' });
}

import '@testing-library/jest-dom/vitest';
import net from 'node:net';
import { afterEach, beforeEach } from 'vitest';

// Plan 35 WP-03: a unit test must never open a Postgres connection. A swallowed
// ECONNREFUSED hides the fact that a test depends on a database being absent (or
// present). We record the attempt at the socket layer, which sees every driver,
// and fail the test in afterEach, because application code often catches and logs
// the connection error itself. Tests that really need a database use
// `vitest.db.config.ts`, which does not load this file.
const POSTGRES_PORTS = new Set([5432, 6543]);
const postgresAttempts: string[] = [];
const originalConnect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function patchedConnect(
  this: net.Socket,
  ...args: unknown[]
): net.Socket {
  const first = args[0];
  let port: number | undefined;
  let host: string | undefined;
  if (typeof first === 'object' && first !== null) {
    port = Number((first as { port?: number | string }).port);
    host = (first as { host?: string }).host;
  } else if (typeof first === 'number' || typeof first === 'string') {
    port = Number(first);
    host = typeof args[1] === 'string' ? args[1] : undefined;
  }
  if (port !== undefined && POSTGRES_PORTS.has(port)) {
    postgresAttempts.push(`${host ?? 'localhost'}:${port}`);
  }
  return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;

beforeEach(() => {
  postgresAttempts.length = 0;
});

afterEach(() => {
  if (postgresAttempts.length > 0) {
    const targets = [...new Set(postgresAttempts)].join(', ');
    postgresAttempts.length = 0;
    throw new Error(
      `Unit test opened a Postgres connection (${targets}). Mock the database, or move this test to the integration suite (vitest.db.config.ts).`,
    );
  }
});
