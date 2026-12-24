-- 0028: Drop the trigram index on chunk text. Idempotent.
--
-- Its only reader was the keyword search's `similarity()` fallback, which compared a short question with a whole
-- chunk, stayed under its floor, and has been replaced by an any-word full-text query. The index is large for a
-- database with a small size limit and is written on every ingest. To restore it:
--   CREATE INDEX chunks_text_trgm_idx ON chunks USING gin (text gin_trgm_ops);

DROP INDEX IF EXISTS chunks_text_trgm_idx;
