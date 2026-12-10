-- 0022: Clean contextual embeddings (Plan 35 WP-20). Additive and idempotent.
--
-- `chunks.text` becomes the raw excerpt only. The template preamble (`[TARGET PHONE: ...]`, source, subject)
-- stays in `contextual_preamble` and is used only to build the embedding input, so prompts, citation excerpts,
-- full-text search and the numeric check no longer see it. Vectors written before this migration were made from
-- preamble + raw excerpt, which is exactly the template, so they are tagged `ctx-template-v1`. Rows that never
-- had a preamble were embedded from the excerpt alone: they are tagged `legacy-raw` and `pnpm ingest:reembed`
-- re-embeds them (embedding calls only, no LLM generation). Nothing is dropped.

ALTER TABLE chunks
  ADD COLUMN IF NOT EXISTS embedding_version text NOT NULL DEFAULT 'ctx-template-v1';
--> statement-breakpoint
UPDATE chunks
   SET embedding_version = 'legacy-raw'
 WHERE contextual_preamble IS NULL
   AND embedding_version = 'ctx-template-v1';
--> statement-breakpoint
-- Only rows whose text still carries a preamble are touched, so a second run changes nothing.
UPDATE chunks
   SET text = raw_excerpt
 WHERE raw_excerpt IS NOT NULL
   AND contextual_preamble IS NOT NULL
   AND text IS DISTINCT FROM raw_excerpt;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chunks_embedding_version_idx ON chunks (embedding_version)
  WHERE embedding_version <> 'ctx-template-v1';
