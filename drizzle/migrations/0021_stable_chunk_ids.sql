-- 0021: Stable, content-addressed chunk identity (Plan 35 WP-05). Additive and idempotent.
--
-- content_hash = sha256(source_id | phone_id | 'v1' | occurrence | excerpt), hex. It matches
-- `chunkContentHash` in src/services/ingest/hashing.ts. `excerpt` is raw_excerpt, or text for rows
-- written before migration 0020. Rows are never deleted by re-ingest any more: removed chunks are
-- marked status = 'retired' so labels, citations and saved answers can still resolve them.

ALTER TABLE chunks
  ADD COLUMN IF NOT EXISTS content_hash text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS retired_at timestamp with time zone;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chunks_status_check') THEN
    ALTER TABLE chunks ADD CONSTRAINT chunks_status_check CHECK (status IN ('active', 'retired'));
  END IF;
END $$;
--> statement-breakpoint
UPDATE chunks c
   SET content_hash = encode(
         sha256(convert_to(
           c.source_id::text || '|' || c.phone_id::text || '|v1|' || h.occurrence::text || '|' || h.excerpt,
           'UTF8')),
         'hex')
  FROM (
    SELECT id,
           coalesce(raw_excerpt, text) AS excerpt,
           (row_number() OVER (
              PARTITION BY source_id, phone_id, coalesce(raw_excerpt, text)
              ORDER BY chunk_index, created_at, id) - 1) AS occurrence
      FROM chunks
     WHERE content_hash IS NULL
  ) h
 WHERE c.id = h.id;
--> statement-breakpoint
-- NULL hashes (rows written by older code paths) are allowed and do not collide.
CREATE UNIQUE INDEX IF NOT EXISTS chunks_source_content_hash_uq ON chunks (source_id, content_hash);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chunks_phone_active_idx ON chunks (phone_id) WHERE status = 'active';
