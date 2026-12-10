-- 0023: Record which model and prompt produced each score (Plan 35 WP-25). Additive and idempotent.
--
-- `aspects.scorer_model` and `aspects.prompt_hash` say what scored the row; `scorecard_runs` carries the same two
-- values for each run. They are also part of the staleness fingerprint, so changing the scoring model or the
-- extraction prompt makes the scorecard re-score instead of silently keeping scores from the old setup. Rows
-- written before this migration have NULL in both columns: their producer is unknown, and they are re-scored the
-- next time the scorecard runs because their stored fingerprint no longer matches.

ALTER TABLE aspects
  ADD COLUMN IF NOT EXISTS scorer_model text;
--> statement-breakpoint
ALTER TABLE aspects
  ADD COLUMN IF NOT EXISTS prompt_hash text;
--> statement-breakpoint
ALTER TABLE scorecard_runs
  ADD COLUMN IF NOT EXISTS scorer_model text;
--> statement-breakpoint
ALTER TABLE scorecard_runs
  ADD COLUMN IF NOT EXISTS prompt_hash text;
