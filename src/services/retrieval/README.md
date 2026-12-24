# Retrieval

Finds the review passages that answer a question about one phone.

**Entry point:** `HybridRetriever.search` in `retriever.ts`, built by `createHybridRetriever` in `factory.ts`.

**Flow:** embed the query once, run vector search (`vector.ts`) and full-text search (`fts.ts`) in parallel, fuse the
two lists (`rrf.ts`), drop near-duplicates (`mmr.ts`), then make sure several sources are represented (`coverage.ts`).
An optional model rerank (`llm-rerank.ts`) runs only when asked for.

**Watch out**

- Every search is scoped to one `phoneId`.
- `fts.ts` uses CRLF line endings. Keep them.
- Keyword hits marked `keywordMatch: 'any-word'` help ranking only. The refusal gate (`chat/crag-gate.ts`) counts
  all-words hits.
- The query-embedding cache key normalises Unicode and whitespace.

**Test:** `pnpm test:retrieval`. **Measure:** `pnpm eval:retrieval:v3` (needs the private gold set).

See ADR [0004](../../../docs/adr/0004-hybrid-retrieval.md).
