/**
 * Billing reconciliation as a recorded job (Plan 35 WP-35).
 *
 * Contents: `runBillingReconcileJob`, shared by the script and the cron route.
 * Notes: a sweep that failed part-way is recorded as not ok, so the heartbeat does not count it.
 * Used by: `scripts/billing-reconcile.ts`, `src/app/api/internal/jobs/route.ts`.
 */
import { reconcileBilling, type ReconcileResult } from '@/services/billing/reconcile';
import { getDb } from '@/services/db/client';

import { recordJobRun } from './jobs';

export async function runBillingReconcileJob(): Promise<ReconcileResult> {
  let result: ReconcileResult | undefined;
  await recordJobRun(getDb(), 'billing-reconcile', async () => {
    result = await reconcileBilling();
    return { ok: result.failures === 0, detail: { ...result } };
  });
  return result!;
}
