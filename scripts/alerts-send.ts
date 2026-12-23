/**
 * Send price-drop and new-review alert emails (Plan 35 WP-43).
 *
 * Contents: one run over all followed phones. `--dry-run` counts without sending.
 *
 * Notes: does nothing when no email provider is configured or migration 0027 is not applied.
 *
 * Used by: `pnpm alerts:send`, `.github/workflows/account-maintenance.yml`.
 */
import { env } from '@/env';
import { alertsEnabled, sendAlerts } from '@/services/alerts/alerts';
import { isMissingTable } from '@/services/alerts/missing-table';
import { getDb } from '@/services/db/client';
import { getEmailDriver } from '@/services/email/driver';
import { logger } from '@/services/logger';

const log = logger.child({ component: 'alerts-send' });

async function main(): Promise<void> {
  if (!alertsEnabled()) {
    log.info('no email provider configured; alerts are off');
    return;
  }
  const dryRun = process.argv.includes('--dry-run');
  const result = await sendAlerts(getDb(), getEmailDriver(), env.NEXT_PUBLIC_SITE_URL, { dryRun });
  log.info({ ...result, dryRun }, 'alert run finished');
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    if (isMissingTable(err)) {
      log.info('migration 0027 is not applied; alerts are off');
      process.exit(0);
    }
    log.error({ err }, 'alert run failed');
    process.exit(1);
  });
