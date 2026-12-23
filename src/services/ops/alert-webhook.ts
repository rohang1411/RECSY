/**
 * Delivery of fired ops alerts to the webhook (Plan 25 WP-19, shared since Plan 35 WP-35).
 *
 * Contents: `postAlertWebhook`.
 * Notes: never throws; a failed delivery is logged and reported as `false`.
 * Used by: `scripts/ops-alerts.ts`, `src/app/api/internal/jobs/route.ts`.
 */
import { logger } from '@/services/logger';

import type { AlertResult } from './alert-rules';

const log = logger.child({ component: 'ops-alert-webhook' });

/** Returns true when there was nothing to send or the webhook accepted it. */
export async function postAlertWebhook(
  webhookUrl: string,
  alerts: readonly AlertResult[],
): Promise<boolean> {
  const fired = alerts.filter((a) => a.fired);
  if (fired.length === 0) return true;

  const content = fired
    .map((a) => `[${a.severity.toUpperCase()}] **${a.key}**: ${a.summary}`)
    .join('\n');

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: `**RECSY Ops Alert Triggered**:\n${content}\n\n*Review dashboard at /internal/usage*`,
        username: 'RECSY Ops Sentry',
      }),
    });
    if (!res.ok) log.error({ status: res.status }, 'alert webhook delivery failed');
    return res.ok;
  } catch (err) {
    log.error({ err }, 'alert webhook delivery failed');
    return false;
  }
}
