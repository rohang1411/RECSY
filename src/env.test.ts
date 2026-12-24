/* eslint-disable no-restricted-syntax -- this file tests process.env parsing. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const originalEnv = { ...process.env };

describe('@/env', () => {
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  it('keeps validation enabled when SKIP_ENV_VALIDATION is "false"', async () => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      SKIP_ENV_VALIDATION: 'false',
    };
    delete process.env.LLM_PROVIDER;

    const { env } = await import('./env');

    expect(env.LLM_PROVIDER).toBe('gemini');
  });

  it('supplies server defaults when SKIP_ENV_VALIDATION is "true"', async () => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      SKIP_ENV_VALIDATION: 'true',
      NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      GEMINI_API_KEY: 'test-gemini-key',
    };
    delete process.env.LOG_LEVEL;
    delete process.env.LLM_PROVIDER;

    const { env } = await import('./env');

    expect(env.LOG_LEVEL).toBe('info');
    expect(env.LLM_PROVIDER).toBe('gemini');
  });

  it('parses flags and numbers even when SKIP_ENV_VALIDATION is "true"', async () => {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      SKIP_ENV_VALIDATION: 'true',
      BILLING_ENABLED: 'false',
      RETRIEVAL_FTS_REWRITE: 'false',
      LLM_CACHE_STORE_RAW: 'false',
      SIGNUPS_ENABLED: 'false',
      YOUTUBE_TRANSCRIPT_EXTERNAL_MIN_GAP_MS: '250',
    };
    delete process.env.PAST_DUE_GRACE_DAYS;
    delete process.env.MCP_LLM_CALLS_PER_DAY;
    delete process.env.DATABASE_URL;

    const { env } = await import('./env');

    expect(env.BILLING_ENABLED).toBe(false);
    expect(env.RETRIEVAL_FTS_REWRITE).toBe(false);
    expect(env.LLM_CACHE_STORE_RAW).toBe(false);
    expect(env.SIGNUPS_ENABLED).toBe(false);
    expect(env.YOUTUBE_TRANSCRIPT_EXTERNAL_MIN_GAP_MS).toBe(250);
    expect(env.PAST_DUE_GRACE_DAYS).toBe(3);
    expect(env.MCP_LLM_CALLS_PER_DAY).toBe(100);
    // A missing required value still does not stop the job.
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('keeps an unparseable value as it is when validation is skipped', async () => {
    vi.resetModules();
    process.env = { ...originalEnv, SKIP_ENV_VALIDATION: 'true', NEXT_PUBLIC_SUPABASE_URL: 'x' };

    const { env } = await import('./env');

    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe('x');
  });
});
