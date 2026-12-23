/**
 * Unit tests for the cron job route.
 *
 * Contents: authorisation and dispatch.
 * Notes: env, database and jobs are mocked.
 * Used by: `pnpm test`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  reconcile: vi.fn(),
  sample: vi.fn(),
}));

vi.mock('@/env', () => ({ env: mocks.env }));
vi.mock('@/services/logger', () => ({ logger: { child: () => ({ error: vi.fn() }) } }));
vi.mock('@/services/ops/alert-webhook', () => ({ postAlertWebhook: vi.fn() }));
vi.mock('@/services/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/services/ops/billing-job', () => ({ runBillingReconcileJob: mocks.reconcile }));
vi.mock('@/services/ops/alert-rules', () => ({ evaluateAllAlertRules: vi.fn(async () => []) }));
vi.mock('@/services/eval/online/review-queue', () => ({ sampleForReview: mocks.sample }));

import { POST } from './route';

const SECRET = 'test-cron-secret-0123456789-0123456789';

const call = (job: string, authorization?: string) =>
  POST(
    new NextRequest(`http://localhost/api/internal/jobs?job=${job}`, {
      method: 'POST',
      headers: authorization ? { authorization } : {},
    }),
  );

describe('POST /api/internal/jobs', () => {
  beforeEach(() => {
    mocks.reconcile.mockReset().mockResolvedValue({ failures: 0 });
    Object.assign(mocks.env, { CRON_SECRET: SECRET, BILLING_ENABLED: true });
  });

  it('is disabled without a secret', async () => {
    mocks.env.CRON_SECRET = undefined;
    expect((await call('billing-reconcile', `Bearer ${SECRET}`)).status).toBe(503);
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it('rejects a missing or wrong token', async () => {
    expect((await call('billing-reconcile')).status).toBe(401);
    expect((await call('billing-reconcile', 'Bearer wrong')).status).toBe(401);
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it('runs billing reconciliation only when billing is enabled', async () => {
    expect((await call('billing-reconcile', `Bearer ${SECRET}`)).status).toBe(200);
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);

    mocks.env.BILLING_ENABLED = false;
    const res = await call('billing-reconcile', `Bearer ${SECRET}`);
    await expect(res.json()).resolves.toEqual({ skipped: 'billing_disabled' });
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);
  });

  it('queues review cases for the sampling job', async () => {
    mocks.sample.mockResolvedValue({ answered: 2 });
    const res = await call('eval-sample', `Bearer ${SECRET}`);
    await expect(res.json()).resolves.toEqual({ answered: 2 });
    expect(mocks.sample).toHaveBeenCalledTimes(1);
  });

  it('answers 404 for an unknown job', async () => {
    expect((await call('nope', `Bearer ${SECRET}`)).status).toBe(404);
  });
});
