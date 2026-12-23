-- 0024: Record runs of scheduled jobs and give pg_cron a metering maintenance function (Plan 35 WP-35). Additive and idempotent.
--
-- `job_runs` is the heartbeat: one row per finished run, whichever scheduler started it. The `job_heartbeat` ops
-- alert fires when a job that has run before has no successful run for two intervals.
-- `recsy_run_metering_maintenance()` mirrors scripts/metering-maintenance.ts so Supabase pg_cron can run it
-- without the web app. Scheduling itself is opt-in: see drizzle/scheduler.sql.

CREATE TABLE IF NOT EXISTS job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_key text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  ok boolean NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS job_runs_key_finished_idx ON job_runs (job_key, finished_at);
--> statement-breakpoint
ALTER TABLE job_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION recsy_run_metering_maintenance()
RETURNS jsonb LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_swept integer;
  v_counters integer;
  v_leases integer;
  v_detail jsonb;
BEGIN
  v_swept := recsy_sweep_expired_leases(500);

  DELETE FROM usage_counters WHERE usage_date < (now() AT TIME ZONE 'UTC')::date - 14;
  GET DIAGNOSTICS v_counters = ROW_COUNT;

  DELETE FROM query_leases
   WHERE status IN ('expired', 'no_charge') AND reserved_at < now() - interval '30 days';
  GET DIAGNOSTICS v_leases = ROW_COUNT;

  -- Keep enough history to check a week of scheduling, not more.
  DELETE FROM job_runs WHERE finished_at < now() - interval '14 days';

  v_detail := jsonb_build_object('sweptLeases', v_swept, 'prunedCounters', v_counters, 'prunedLeases', v_leases);
  INSERT INTO job_runs (job_key, started_at, finished_at, ok, detail)
  VALUES ('metering-maintenance', v_started, clock_timestamp(), true, v_detail);
  RETURN v_detail;
END $$;
--> statement-breakpoint
DO $$
DECLARE r text;
BEGIN
  REVOKE ALL ON FUNCTION recsy_run_metering_maintenance() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION recsy_run_metering_maintenance() FROM %I', r);
      EXECUTE format('REVOKE ALL ON TABLE job_runs FROM %I', r);
    END IF;
  END LOOP;
END $$;
