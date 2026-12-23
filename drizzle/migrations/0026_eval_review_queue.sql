-- 0026: Online eval review queue (Plan 35 WP-16). Additive and idempotent.
--
-- Holds references only, never copies of text. Each row points at one Q&A query or one recommendation turn and is
-- deleted with it, so clearing history, account deletion and retention pruning also empty the queue.

CREATE TABLE IF NOT EXISTS eval_review_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query_id uuid REFERENCES chat_queries(id) ON DELETE CASCADE,
  turn_id uuid REFERENCES recommendation_turns(id) ON DELETE CASCADE,
  stratum text NOT NULL,
  verdict text CHECK (verdict IN ('good', 'bad', 'skip')),
  tag text CHECK (char_length(tag) <= 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CHECK ((query_id IS NULL) <> (turn_id IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS eval_review_queue_query_uniq ON eval_review_queue (query_id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS eval_review_queue_turn_uniq ON eval_review_queue (turn_id);
--> statement-breakpoint
ALTER TABLE eval_review_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE eval_review_queue FROM %I', r);
    END IF;
  END LOOP;
END $$;
