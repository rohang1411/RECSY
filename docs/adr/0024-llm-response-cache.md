# ADR 0024 — LLM response cache

Date: 2026-12-23
Status: Accepted (records behaviour already in `src/services/llm/cache.ts`)

## Context

The free LLM tiers limit requests per day. Identical requests (the same model, messages and settings) should not
spend that allowance twice.

## Decision

- `CachedLlmProvider` wraps every provider. It stores responses in the Postgres table `llm_cache`.
- **Key:** SHA-256 over a version tag, the model, the messages, temperature, output limit, schema name and the
  routing settings (task class, preferred tier, user mode, thinking, BYOK provider name). The user's API key is
  never part of the key or the row.
- **Invalidation:** an entry is ignored after 30 days and deleted by `scripts/db-prune.ts`. A structured response is
  re-validated against the current schema on read and refetched if it no longer fits. Changing the key version
  abandons all entries.
- **Streaming:** `chatStream` itself never reads or writes the cache. A caller that wants a cached answer uses
  `lookupChat` before streaming and `storeChat` after.
- **Embeddings** are not cached here.
- **Limits:** a response over 1 MiB is not stored. Cache reads and writes that fail are logged and ignored.
  Concurrent identical requests in one process share one call.
- **Privacy:** the prompt is not stored. With `LLM_CACHE_STORE_RAW=true`, the first 500 characters are kept for
  debugging.

## Consequences

- The cache is shared between users, so identical requests get the same answer, including for BYOK requests.
  The response itself can restate what was asked.
- `LLM_CACHE_ENABLED=false` turns it off, which evaluation runs need in order to measure the model.

## Alternatives considered

- An in-memory cache: lost on every serverless cold start.
- A semantic (similarity) cache: can return an answer to a different question.
