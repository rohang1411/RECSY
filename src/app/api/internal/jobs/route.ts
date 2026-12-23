/**
 * POST /api/internal/jobs?job=<key>: run a scheduled job on demand (Plan 35 WP-35).
 *
 * Contents: `billing-reconcile`, `ops-alerts` and `eval-sample`, for Supabase pg_cron (see `drizzle/scheduler.sql`).
 *
 * Notes: authorised by `Authorization: Bearer <CRON_SECRET>`, compared in constant time; without `CRON_SECRET`
 * the route answers 503. The job is a query parameter so no resource id appears in the path. Metering maintenance is not here: pg_cron calls its SQL function directly.
 *
 * Used by: pg_cron.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { env } from '@/env';
import { getDb } from '@/services/db/client';
import { sampleForReview } from '@/services/eval/online/review-queue';
import { logger } from '@/services/logger';
import { evaluateAllAlertRules } from '@/services/ops/alert-rules';
import { postAlertWebhook } from '@/services/ops/alert-webhook';
import { runBillingReconcileJob } from '@/services/ops/billing-job';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const log = logger.child({ route: 'POST /api/internal/jobs' });

const digest = (value: string) => createHash('sha256').update(value).digest();

async function opsAlerts() {
  const results = await evaluateAllAlertRules(getDb(), {
    quotaMode: env.QUOTA_MODE,
    isProduction: env.NODE_ENV === 'production',
    launchActive: true,
    defaultCap: env.GLOBAL_DAILY_PLATFORM_CAP_DEFAULT,
  });
  const delivered = env.ALERT_WEBHOOK_URL
    ? await postAlertWebhook(env.ALERT_WEBHOOK_URL, results)
    : false;
  return { fired: results.filter((r) => r.fired).map((r) => r.key), delivered };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ code: 'NOT_CONFIGURED' }, { status: 503 });
  }
  const presented = request.headers.get('authorization') ?? '';
  if (!timingSafeEqual(digest(presented), digest(`Bearer ${env.CRON_SECRET}`))) {
    return NextResponse.json({ code: 'UNAUTHORIZED' }, { status: 401 });
  }

  const job = request.nextUrl.searchParams.get('job') ?? '';
  try {
    if (job === 'ops-alerts') return NextResponse.json(await opsAlerts());
    if (job === 'eval-sample') return NextResponse.json(await sampleForReview(getDb()));
    if (job === 'billing-reconcile') {
      if (!env.BILLING_ENABLED) return NextResponse.json({ skipped: 'billing_disabled' });
      return NextResponse.json(await runBillingReconcileJob());
    }
    return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  } catch (err) {
    log.error({ err, job }, 'scheduled job failed');
    return NextResponse.json({ code: 'INTERNAL' }, { status: 500 });
  }
}
