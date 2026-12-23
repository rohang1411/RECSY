-- 0025: Feedback on Q&A answers (Plan 35 WP-43). Additive and idempotent.
--
-- One row per answer; voting again replaces it. Rows are deleted with their chat_queries row, so clearing history,
-- account deletion and retention pruning remove feedback too. Feedback on recommendation picks uses the existing
-- recommendation_feedback table.

CREATE TABLE IF NOT EXISTS chat_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query_id uuid NOT NULL REFERENCES chat_queries(id) ON DELETE CASCADE,
  rating text NOT NULL CHECK (rating IN ('up', 'down')),
  reason text CHECK (reason IN ('wrong_spec', 'unsupported', 'unhelpful', 'other')),
  sentence text CHECK (char_length(sentence) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS chat_feedback_query_uniq ON chat_feedback (query_id);
--> statement-breakpoint
ALTER TABLE chat_feedback ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE chat_feedback FROM %I', r);
    END IF;
  END LOOP;
END $$;
