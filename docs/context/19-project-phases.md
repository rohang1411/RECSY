## 19. Project Phases & Progress

| Phase                       | Scope                                                    | Status         | Notes                                                                                                                    |
| --------------------------- | -------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 0 — Scaffold                | Next.js, TS strict, design tokens, services skeleton, CI | ✓ (2026-04-19) | See change log                                                                                                           |
| 1 — Database                | Extensions, migrations, RLS, aspect + phone seeds        | ✓ (2026-04-21) | All gates green; 6/6 smoke                                                                                               |
| 2 — Ingestion               | TS adapters (YT/Reddit/Article), idempotency, CI cron    | ✓ (2026-04-21) | Article e2e 10/10; YT fallback shipped, IP-throttled in dev                                                              |
| 3 — Retrieval + phone pages | Hybrid search, Q&A with citations                        | ✓ (2026-04-21) | MVP: `/api/ask`, `/p/[slug]`, rate limit, `retrieval:smoke`; E2E/eval follow-ups                                         |
| 4 — Aspect scorecard        | Agent graph, aspects rows, phone UI                      | ✓ (2026-04-21) | MVP: ADR 0006; calibration + multi-query deferred; automation hardened 2026-05-15 (see §22)                              |
| 5 — Recommender             | Intake, candidate gen, ranker                            | ✓ (2026-04-21) | MVP: ADR 0007; spec_embedding + Pro tie-break deferred                                                                   |
| 6 — Browse                  | URL faceted filters, server-side list                    | ✓ (2026-04-21) | MVP: ADR 0008; `search-params` + Drizzle `where`                                                                         |
| 7 — Polish                  | Compare/About/phone UX, PWA, SEO, OG, analytics          | ▲              | ADR 0009 + 0010: manifest, SEO, OG, analytics, compare pickers, sample images; SW offline + optional eval job follow-ups |

Acceptance for every phase: green CI + ADR(s) for non-obvious decisions +
this document updated.

### Phase 1 acceptance — met

- ✅ `pnpm db:setup` idempotently: extensions → migrate → RLS → seed (7 aspects, 20 phones).
- ✅ `pnpm db:smoke` returns 6/6: extensions, 12 tables, aspect/phone seeds, vector
  round-trip (cosine distance `0.00e+0` on identity match), and HNSW index plan.
- ✅ `pnpm typecheck` · `lint` · `format:check` · `test` · `build` all green.
- ✅ This document updated.

### Phase 2 progress (Ingestion)

**Pivot.** The original plan called for a Python 3.12 sidecar. At the
start of Phase 2 we revisited the trade-offs and consolidated on a
TypeScript-only implementation co-located with the web app. Rationale and
consequences: [ADR 0003](../adr/0003-ingestion-typescript.md).

**Shipped (code, tests, infra, docs):**

- `src/services/ingest/types.ts` — `SourceAdapter` protocol + Zod-
  validated DTOs (`SourceCandidate`, `RawSource`, `RawChunk`,
  `AdapterRunSummary`).
- `src/services/ingest/chunking.ts` — sentence-aligned token-bounded
  chunker. 9 unit tests (splitSentences, chunkText, countTokens) passing.
- `src/services/ingest/hashing.ts` — sha256 helper + 4 unit tests.
- `src/services/ingest/embedder.ts` — `ChunkEmbedder` batches 50
  texts/call, `p-limit` concurrency, `p-retry` with exponential backoff.
- `src/services/ingest/writer.ts` — `IngestionWriter`: transactional,
  idempotent via `content_hash`; writes `sources` + `chunks` + one
  `ingest_runs` telemetry row per attempt.
- `src/services/ingest/adapters/article.ts` — `linkedom` +
  `@mozilla/readability`; discovery is a no-op (CLI `--url` only).
- `src/services/ingest/adapters/youtube.ts` — `youtubei.js` Innertube;
  timestamp-aware chunking with `?t=<sec>` deep-link anchors.
- `src/services/ingest/adapters/reddit.ts` — Reddit's public JSON API;
  allowlisted subreddits with score/spam floors.
- `src/services/ingest/orchestrator.ts` — isolates adapter failures,
  aggregates telemetry per-phone.
- `scripts/ingest.ts` + `pnpm ingest` CLI — `--phone`, `--adapter`,
  `--url`, `--limit`, `--hint`, `--dry-run`.
- `.github/workflows/ingest.yml` — `workflow_dispatch` + 03:17 UTC cron,
  per-phone concurrency keys, secrets-aware.
- `docs/ingest/README.md` — operator's guide.

**Phase 2 acceptance — met (2026-04-21):**

- ✅ **Embedding model migrated.** `text-embedding-004` was retired on
  Gemini's v1beta endpoint; switched to `gemini-embedding-001` with
  `outputDimensionality: 768` (matches the `vector(768)` schema) and
  `taskType: 'RETRIEVAL_DOCUMENT'`. Dimension is hardcoded in
  `src/services/llm/gemini.ts` as `EMBEDDING_DIMENSIONS` — coupling it
  tightly to the DB schema prevents a class of env-var drift bugs.
- ✅ **YouTube transcript fallback.** Three-tier chain implemented
  (Innertube `getTranscript` → Info-object captions → watch-page HTML
  scrape). Ranks tracks (manual EN → ASR EN → any EN → any) and walks
  the list until a non-empty response lands. See
  `src/services/ingest/adapters/youtube-transcript.ts` + unit tests
  (`rankCaptionTracks`, `parseJson3Transcript`,
  `extractCaptionTracksArray`, `normaliseRawTrack`).
- ✅ **Live article end-to-end** (`pnpm ingest:smoke`). Runs a full
  `discover → fetch → chunk → embed → write` pass against a real
  Wikipedia article for `google-pixel-9-pro-xl`, then reruns to verify
  idempotency. 10/10 checks pass: 1 source + 23 chunks written on
  pass 1, all embeddings are 768-dim, chunk indices are contiguous,
  pass 2 records `skipped: unchanged-content` with zero new chunks and
  an advanced `last_fetched_at`, and `ingest_runs` logs both passes.
- ✅ **Graceful YouTube degradation.** Where YouTube refuses captions
  (datacenter-IP throttling — see §13 Known Issues), the adapter skips
  the source cleanly; the orchestrator counts `skippedUnusable` and
  continues (usually **no** `ingest_runs` row for not-found — see audit
  trail gaps). No hangs, no data corruption.
- ✅ **Ingestion resumability (2026-05-15).** `ingest_runs` gains
  `stage`, `error_code`, `retry_after`, `candidate_title`; `phones.last_ingest_status`;
  `recordFailedRun` + hash pre-check; `pickResumePhones` / `--resume-failed`;
  `ingest-resume.yml`; `pnpm ingest:report` quota + status sections.
  Plan: [`ingestion-resumability-and-intelligent-retry.md`](../ImplementationPlans/ingestion-resumability-and-intelligent-retry.md).
- ✅ **Unit tests.** 42/42 green across 4 ingestion test files.
- ✅ **`pnpm typecheck`** green (`gemini-embedding-001` migration
  surfaced a `p-retry` v8 `RetryContext` API change — fixed).
- ✅ **CI.** `.github/workflows/ingest.yml` provides manual dispatch +
  nightly 03:17 UTC cron; concurrency keyed per-phone.

**Deferred to Phase 3 (by design, not blockers):**

- A `ingest_runs` query inside `pnpm db:smoke` that asserts
  non-zero-`success` rows after an e2e run (currently verified
  ad-hoc by `ingest-smoke.ts`). Worth folding into `db:smoke` once the
  retrieval layer exists and exercises the same rows.
- Residential-IP proxy evaluation for YouTube (only matters when we
  actually need higher YouTube coverage — currently articles + Reddit
  cover our corpus needs).

### Phase 3 progress (Retrieval + phone pages)

**Locked-in design.** [ADR 0004](../adr/0004-hybrid-retrieval.md)
ratifies the hybrid retrieval pipeline: vector (cosine, pgvector
HNSW) + FTS (tsvector + `pg_trgm` fallback) → RRF fusion → MMR
rerank → source-coverage clamp. Parameter defaults and non-goals
(no HyDE, no cross-encoder, no external vector DB) are frozen.

**Shipped (code, tests, migration, docs):**

- Migration `drizzle/fts.sql` adds `chunks.text_tsv` (generated
  `tsvector`), a GIN index on the tsvector, and a `gin_trgm_ops`
  GIN index on `chunks.text`. Idempotent (`IF NOT EXISTS`) and
  wired into step 3/5 of `pnpm db:setup`.
- `pnpm db:smoke` checks the generated column + both GIN indexes + the
  `rate_limits_key_window_uniq` index (Phase 3 acceptance). 8/8 green
  against the live DB after `db:setup`.
- `src/services/retrieval/` full module:
  - `types.ts`, `vector.ts`, `fts.ts`, `rrf.ts`, `mmr.ts`,
    `coverage.ts`, `retriever.ts`, `index.ts` barrel.
  - 3 pure-function test files: `rrf.test.ts`, `mmr.test.ts`,
    `coverage.test.ts` — 26 tests, including a bug caught in
    review (default `maxPerSource` was using `floor`, should be
    `ceil`, else k=4/min=3 returns 3 chunks instead of 4).
- `docs/retrieval/README.md` operator guide with call-site
  example, tuning knobs, observability/debugging playbook, and
  extension hooks (adding a third retriever, enabling LLM rerank,
  adding HyDE).

**Also shipped (same Phase 3 tranche):**

- `getPostgres()` + `createHybridRetriever()` factory; `src/services/rate-limit/`
  (`consumeAskRateLimit`); `src/services/chat/` (`runPhoneQna`,
  `citations.ts`, `persistChatQuery`); `POST /api/ask`; `/p/[slug]` with
  `PhoneHeader`, `PhoneChat`, `CitationChip`; `pnpm retrieval:smoke`;
  `drizzle/fts.sql` adds `rate_limits_key_window_uniq`; Drizzle schema uses
  matching `uniqueIndex`.

**Phase 3+ polish (shipped in the same phase tranche):**

- Playwright (`pnpm e2e`): seeded phone SSR smoke + client NDJSON parsing with
  `POST /api/ask` mocked (no Gemini in CI). See [ADR 0005](../adr/0005-e2e-and-evaluation.md).
- Retrieval fixtures: `fixtures/eval/retrieval-fixtures.json` + `pnpm eval:retrieval`
  (DB + embeddings; local/staging — not default `quality` CI).
- Optional structured LLM rerank after MMR when `RETRIEVAL_LLM_RERANK=true`
  (extra Flash call; automatic fallback to MMR + coverage on failure).

**Still open:**

- Token-true streaming while preserving citation guarantees.
- Tier-3 generative citation eval (threshold TBD — see Q4).

**Phase 3 quality gates as of 2026-04-21:**

- ✅ `pnpm typecheck` clean.
- ✅ `pnpm test` (Vitest) + `pnpm e2e` (Playwright) in CI.
- ✅ `pnpm lint` clean.
- ✅ `pnpm db:smoke` 8/8 green (includes rate-limit unique index).

### Phase 6 progress (Browse + filter)

**Locked-in design.** [ADR 0008](../adr/0008-browse-filters-mvp.md) — query string
is the filter source of truth; `GET` form; parsed `BrowseFilterState` drives
Drizzle, not ad hoc string SQL for user-supplied values.

**Shipped (code, tests, docs):**

- `src/features/browse/search-params.ts` — `parseBrowseSearchParams`,
  `browseFiltersToQueryString`, `isDefaultBrowseState`; unit tests
  `search-params.test.ts`.
- `src/features/browse/query.ts` — `browseWhereFromState` (active rows, optional
  brand `inArray`, MSRP bounds with null exclusion, foldable from JSONB
  `spec_json`).
- `src/app/browse/` — `page.tsx` (distinct brands for checkboxes, filtered list),
  `browse-filters-form.tsx`, `search-params-helpers.ts`.

**Phase 6 quality gates as of 2026-04-21:**

- ✅ `pnpm typecheck` · `test` · `lint` · `build` green.
- ✅ [`docs/browse/README.md`](../browse/README.md) operator note.
