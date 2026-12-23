-- =============================================================================
-- Scheduler for money-touching jobs (Plan 35 WP-35). OPT-IN: not applied by `pnpm db:setup`.
--
-- GitHub cron skips most of its scheduled runs, so billing reconciliation, metering maintenance and the ops alert
-- sweep move to Supabase pg_cron, which is available on the free plan. Run this once in the Supabase SQL editor,
-- after migration 0024 is applied and the app is deployed with CRON_SECRET set.
--
-- Before running, store the two secrets in Vault (once; do not commit the values):
--   select vault.create_secret('https://YOUR-APP-HOST', 'recsy_app_url');
--   select vault.create_secret('THE-SAME-VALUE-AS-CRON_SECRET', 'recsy_cron_secret');
--
-- Re-running is safe: cron.schedule replaces a job with the same name. To stop one:
--   select cron.unschedule('recsy-billing-reconcile');
--
-- Check it works:
--   select job_key, ok, finished_at from job_runs order by finished_at desc limit 10;
--   select status_code, error_msg, created from net._http_response order by created desc limit 10;
--
-- The GitHub workflows can stay as a fallback: all three jobs are safe to run twice.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

SELECT cron.schedule(
  'recsy-metering-maintenance',
  '*/15 * * * *',
  $$SELECT recsy_run_metering_maintenance();$$
);

SELECT cron.schedule(
  'recsy-billing-reconcile',
  '*/30 * * * *',
  $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recsy_app_url')
      || '/api/internal/jobs?job=billing-reconcile',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recsy_cron_secret')
    ),
    timeout_milliseconds := 60000
  );
  $$
);

SELECT cron.schedule(
  'recsy-ops-alerts',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recsy_app_url')
      || '/api/internal/jobs?job=ops-alerts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recsy_cron_secret')
    ),
    timeout_milliseconds := 30000
  );
  $$
);

-- Pick cases from the last day for review at /internal/eval/review (Plan 35 WP-16). No model calls.
SELECT cron.schedule(
  'recsy-eval-sample',
  '15 2 * * *',
  $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recsy_app_url')
      || '/api/internal/jobs?job=eval-sample',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recsy_cron_secret')
    ),
    timeout_milliseconds := 30000
  );
  $$
);
