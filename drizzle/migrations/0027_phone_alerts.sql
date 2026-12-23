-- 0027: Opt-in price-drop and new-review alerts (Plan 35 WP-43). Additive and idempotent.
--
-- One row per signed-in user and phone. `last_price` is the recorded (not estimated) regional price when the user
-- opted in or was last told; `checked_at` marks how far new sources have been reported.

CREATE TABLE IF NOT EXISTS phone_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  phone_id uuid NOT NULL REFERENCES phones(id) ON DELETE CASCADE,
  country_code text NOT NULL,
  last_price numeric(12, 2),
  last_currency text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS phone_alerts_user_phone_uniq ON phone_alerts (user_id, phone_id);
--> statement-breakpoint
ALTER TABLE phone_alerts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE phone_alerts FROM %I', r);
    END IF;
  END LOOP;
END $$;
