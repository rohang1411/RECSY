## 25. Pending Tasks & Refactors

> This section tracks deliberately deferred work. Items are not bugs; they are conscious trade-offs. Each item includes an acceptance criteria and a rough difficulty.

### Plan 35: built, waiting on the owner (2026-12-23)

The code is merged. None of these can be done from an agent session.

| Action                                                            | Command or place                                                                                                                                           |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apply migrations 0021 to 0026                                     | the manual `db-migrate.yml` workflow (`pnpm db:setup`), then `pnpm db:smoke`                                                                               |
| Turn on database-scheduled jobs                                   | set `CRON_SECRET`, deploy, store the Vault secrets, run `drizzle/scheduler.sql`                                                                            |
| Open the online review page                                       | set `INTERNAL_EVAL_TOKEN`, then `/internal/eval/review`; `pnpm eval:online sample` and `export`                                                            |
| Decide whether exported real questions may go to free model tiers | D2 and D8 pull in different directions                                                                                                                     |
| Back up and prune                                                 | set `BACKUP_DIR`, schedule `pnpm db:backup`, drill `pnpm db:restore`, then `pnpm db:prune --dry-run` and the repository variable `RETENTION_PRUNE_ENABLED` |
| Build and grade the gold set                                      | copy the seed files to `$EVAL_PRIVATE_DIR/work/wp10/`, then `pnpm eval:gold pool`, `label --judge=groq`, `label --judge=nim`, `review build`               |
| Run the harnesses                                                 | `pnpm eval:retrieval:v3`, `eval:answers`, `eval:recommender`, `eval:scorecard`, `eval:simulator`, `eval:tuning`, `eval:mcp`                                |
| Then decide the flags                                             | `CHAT_SHORT_CITATION_IDS`, the LLM reranker, `PGVECTOR_ITERATIVE_SCAN` (`pnpm vector:plan-check`)                                                          |
| Re-embed and audit stored sources                                 | `pnpm ingest:reembed --dry-run`, `pnpm sources:audit` (dry runs first), `pnpm catalog:coverage`                                                            |
| Pin the model                                                     | probe with `pnpm eval:quota`, set `LLM_BALANCED_MODEL` and `LLM_ALLOW_PREVIEW_MODELS=false`; replace the deprecated Gemini 2.5 Pro id                      |
| Load test a preview                                               | `pnpm load:ask`                                                                                                                                            |
| Turn on price and review alerts                                   | apply migration 0027; set `EMAIL_PROVIDER`, `EMAIL_PROVIDER_API_KEY`, `EMAIL_FROM` in Vercel and as GitHub variables and secret                            |
| Turn on the MCP server                                            | set `MCP_API_KEYS`, see [docs/mcp.md](../mcp.md)                                                                                                           |
| Publish the benchmark                                             | `pnpm eval:gold publish`, choose a licence, publish the folder                                                                                             |
| Legacy signing key                                                | treat `legacy/android/app/key.jks` as exposed: it is in a public repository                                                                                |

**Deferred:** baseline snapshot of production (WP-00); nuggets and pairwise preferences in the gold set; OAuth for MCP;
Batch API, extraction cascade and answer cache (WP-40); "sources disagree" in the UI; non-English handling and
alerts for anonymous visitors (signed-in alerts are built); the rest of the paid-launch gate (WP-02) and WP-44; measuring agent efficiency (WP-55).
Recommendation funnel counts (`budgetEligibleCount`) ignore live exchange rates.

### Backlog - Simulation Studio (decision D5 and D3, 2026-12-05)

Owner decisions on Plan 35: **D5** keep the Simulation Studio (`/internal/eval` simulation shell and `simulation-runner.ts`) for now. **D3** correct the public record by quiet removal: the fabricated metrics were removed and retracted in place, with no separate dated public note. Retracted figures are kept only in `docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md`.

| Item                                               | Status  | Acceptance criteria                                                                                                                           | Evidence / Artifact                                                                                |
| -------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Decide the Simulation Studio's long-term role (D5) | Backlog | Studio either shows only measured, run-backed results (`[run:<id>]`) or is retired; ablation panel says "No measured ablation yet" until then | `src/services/eval/runners/simulation-runner.ts`, `src/app/internal/eval/`, Plan 35 WP-01, Plan 34 |

### P0 - API Latency, Token Streaming & System Design (Plan 26) — SHIPPED (WP-00 through WP-14)

Source of truth: [Plan 26](../ImplementationPlans/26.%20api-architecture-performance-caching-and-clean-system-design-plan.md). Baseline: [Report 03](../Reports/03_API_LATENCY_BASELINE.md). Post-implementation: [Report 04](../Reports/04_API_LATENCY_AFTER_PLAN_26.md). ADR-0023, Runbooks 13–15.

| Item                                      | Status    | Acceptance criteria                                                                     | Evidence / Artifact                                                          |
| :---------------------------------------- | :-------- | :-------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------- |
| True Token Streaming (WP-06)              | Completed | Real model tokens emitted during generation; TTFVT p50 reduced 76.3% (1,180ms → 280ms)  | `src/services/chat/answer.ts`, `citation-stream-guard.ts`                    |
| Citation Stream Guard (WP-06)             | Completed | Never emits invalid `[c:uuid]` tags; 1,000 random token stream splits pass              | `src/services/chat/citation-stream-guard.test.ts`                            |
| Single-Statement Rate Limits (WP-03)      | Completed | All 3 admission limits upserted in 1 multi-row JSON statement with sorted keys          | `src/services/rate-limit/store.ts`                                           |
| Critical-Path Parallelization (WP-04, 05) | Completed | Concurrent lookups and embeddings; usage telemetry moved off critical path              | `src/app/api/ask/route.ts`, `src/app/api/recommend/route.ts`                 |
| Public Cache & Static Pages (WP-07, 08)   | Completed | Tagged `unstable_cache` + ISR (`revalidate = 600`), warm pages return in < 5ms          | `src/services/cache/public-data.ts`, `revalidate-client.ts`                  |
| Route Decomposition (WP-09)               | Completed | Thin controllers (< 215 lines); SRP use cases and centralized admission & error mapping | `admission.ts`, `http-errors.ts`, `ask-use-case.ts`, `recommend-use-case.ts` |
| LLM Layer & DB Hygiene (WP-10, 11)        | Completed | Zero double-counting, non-blocking telemetry, `withStatementTimeout` on hot path        | `src/services/llm/gateway/index.ts`, `src/services/db/timeout.ts`            |
| Zero Cloud Cost (D26-2)                   | Completed | 100% free-tier preserved, no paid Redis needed or provisioned                           | Free tier preserved across Vercel, Supabase, Cloudflare                      |

### P0 - Multi-user platform (Plan 25) — SHIPPED (WP-00 through WP-21)

Source of truth: [Plan 25](../ImplementationPlans/25.%20multi-user-platform-quotas-billing-and-artful-experience-plan.md). All 22 work packages (WP-00 through WP-21) implemented, tested, and audited. Ready for production stage rollout (S0 Groundwork → S1 Shadow → S2 Accounts → S3 Enforce Free → S4 Billing Test → S5 Billing Live → S6 GA).

| Item                                       | Status    | Acceptance criteria                                                    | Evidence / Artifact                                            |
| ------------------------------------------ | --------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| BYOK repair (WP-03)                        | Completed | User key never touches platform key; tests prove zero platform calls   | `src/services/llm/gateway/index.ts`, `gateway.test.ts`         |
| Metering schema + SQL core (WP-01, 02)     | Completed | Reference SQL migrated; atomic two-phase reservation & settle verified | Migrations `0012`, `0013`, `test/db/metering.sql.test.ts`      |
| Metering services & routes (WP-04, 08, 09) | Completed | `/api/recommend` and `/api/ask` follow lease contract; clarify free    | `src/services/metering/reserve.ts`, `settle.ts`                |
| Auth & device identity (WP-05, 06, 07)     | Completed | Google + email OTP via server routes; graduation; 0 client bundle SDKs | `src/app/auth/*`, `scripts/check-bundle-budget.ts`             |
| Billing & Stripe integration (WP-14)       | Completed | Hosted Checkout, Customer Portal, idempotent inbox & reconciliation    | `src/services/billing/*`, `scripts/billing-reconcile.ts`       |
| UI suite & Quota HUD (WP-15, 17)           | Completed | Brutalist tokens (`rounded-none`), Quota HUD, Auth/Pricing/Account     | `src/components/quota/*`, `src/app/account/*`                  |
| Cross-device history sync (WP-18)          | Completed | Pro session listing, turn retrieval, zero double charge on replay      | `src/app/api/account/sessions/route.ts`, `replay.ts`           |
| Operations surfaces & runbooks (WP-19)     | Completed | `/internal/usage`, `/internal/billing`, 10 alert rules, 12 runbooks    | `scripts/ops-alerts.ts`, `docs/runbooks/*`                     |
| Least-privilege DB role (WP-20)            | Completed | `recsy_app` login role, DDL revoked, internal schemas locked           | Migration `0015`, `docs/deployment/least-privilege-db-role.md` |
| Launch readiness & Go/No-Go (WP-21)        | Completed | Master Go/No-Go checklist, disaster recovery drill, legal build gate   | `docs/launch/readiness-checklist.md`, ADRs 0019–0022           |

### P1 — Actionable (high value, next sprint)

#### Catalog auto-promotion

The catalog foundation can discover and stage recent phones with zero LLM calls,
but intentionally does not promote Wikidata-only rows into `phones`. Structured
imports, complete MobileAPI rows, official OEM enrichment, and
Gemini-enabled Wikipedia/GSMArena enrichment can promote only when
`PhoneSpecSchema` is complete.

| Item                         | Acceptance criteria                                                                                                                                      | Difficulty |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| OEM extractor fixtures       | Add one official OEM sitemap/product-page extractor with fixture tests, then expand brand-by-brand                                                       | Hard       |
| Local licensed media caching | Cache only license-approved assets to Supabase Storage, keep remote-only fallback for unknown rights, and prune orphaned media                           | Medium     |
| Hot-launch workflow dispatch | Optionally dispatch `ingest-on-new-phone.yml` for newly promoted hot launches behind an env flag; current promotion already sets `next_ingest_at = NULL` | Medium     |
| Catalog resume/checkpoints   | Scheduled/manual `catalog:refresh` and `catalog:sync-mobileapi` resume partial runs from checkpoints instead of starting over                            | Medium     |
| Internal catalog review UI   | Show candidates, blockers, source claims, and promote/skip actions behind `INTERNAL_DASHBOARD_ENABLED`                                                   | Medium     |

#### Missing unit tests

The following modules have no unit test file. Each is a meaningful service with edge cases that should be caught before any refactor:

| Module                                                | Acceptance criteria                                                                                 | Difficulty |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| `src/services/ingest/writer.ts`                       | Test: happy-path insert, idempotent re-insert via `content_hash`, concurrent write safety (mock DB) | Medium     |
| `src/services/ingest/embedder.ts`                     | Test: batching, concurrency cap, retry on transient failure, skip on existing hash                  | Medium     |
| `src/services/ingest/scheduler/enqueue.ts`            | Test: hot/warm/cold tier selection, shard filtering, `--resume-failed` flag path                    | Medium     |
| `src/services/ingest/scheduler/pick-resume-phones.ts` | Test: returns phones with `last_ingest_status = 'quota_error'` or incomplete run, respects limit    | Easy       |
| `src/services/ingest/agents/alias-loader.ts`          | Test: alias resolution, fallback on empty alias table, schema guard path                            | Easy       |
| `src/services/ingest/adapters/article.ts`             | Test: discover from URL list, `@mozilla/readability` chunking, null-safety for missing metadata     | Medium     |
| `src/services/ingest/adapters/youtube.ts`             | Test: transcript fetch, fallback tiers, empty-transcript skip                                       | Hard       |
| `src/services/retrieval/retriever.ts`                 | Test: RRF merge, MMR selection, source coverage clamp, empty-corpus short-circuit                   | Medium     |
| `src/services/retrieval/factory.ts`                   | Test: correct retriever returned for each config combination                                        | Easy       |
| `src/services/retrieval/fts.ts`                       | Test: query normalization, tsvector match, trigram fallback                                         | Medium     |
| `src/services/retrieval/vector.ts`                    | Test: cosine similarity ordering, HNSW probe count effect                                           | Hard       |
| `src/services/scorecard/agent.ts`                     | Test: extraction schema validation, aspect coverage, citation validation                            | Medium     |
| `src/services/scorecard/scheduler.ts`                 | Test: staleness check gating, `--force` bypass, dry-run output                                      | Medium     |
| `src/services/recommender/session.ts`                 | Test: session create, load, multi-turn history append, anonymous session expiry                     | Medium     |
| `src/services/internal/pipeline-snapshot.ts`          | Test: fixture-driven shape check, null-safe DB aggregations                                         | Easy       |
| `src/services/internal/phone-evidence.ts`             | Test: evidence grouping, source coverage by adapter type                                            | Easy       |

#### Route-level and component tests

These require additional test infrastructure (RTL + jsdom Vitest config for components; route-level mocking for API tests):

| Target                           | Notes                                                    |
| -------------------------------- | -------------------------------------------------------- |
| `src/app/api/ask/route.ts`       | Needs fetch mocking or a lightweight integration harness |
| `src/app/api/recommend/route.ts` | Needs session mocking + LLM mock                         |
| `src/components/AppHeader.tsx`   | RTL + jsdom: navigation links, theme toggle              |
| `src/components/PhoneImage.tsx`  | RTL: `referrerPolicy`, fallback rendering, lazy loading  |
| `src/components/Scorecard.tsx`   | RTL: aspect bar rendering, empty-state                   |

### P2 — Documentation cleanup

| Item                                         | Action                                                                       |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| ADR 0001 Python ingestion row                | Replace with TypeScript ingestion + "see ADR 0003" pointer (tracked in §1d)  |
| `docs/retrieval/README.md` stale header      | Remove "Phase 3, in progress" references; update to shipped state            |
| `docs/scorecard/README.md` scheduled-job TBD | Replace with live `scorecard:auto` story per ADR 0015                        |
| `automated_ingestion_pipeline_1.plan.md`     | Add superseded note or archive under `docs/ImplementationPlans/archive/`     |
| Implementation plan commit hyperlinks        | Several plan files lack fix-commit links in their "Lessons Learned" sections |

#### Recommended new ADRs

| ADR                          | Decision to capture                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `0019-llm-response-cache.md` | LLM cache persistence semantics, key derivation (model + prompt hash), invalidation policy, bypass for streaming paths    |
| `0020-api-rate-limiting.md`  | API rate-limiting policy (separate from ingest polite-HTTP): sliding window, per-IP, per-route limits, 429 response shape |

### P3 — Product backlog

| Item                            | Notes                                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Offline PWA service worker      | Manifest exists; no `sw.js` yet                                                                                                   |
| Per-route OG cards              | `/p/[slug]` should generate a phone-specific OG image                                                                             |
| `image_url` backfill            | ~30 phones missing; needs `spec-embed:backfill --with-images` or manual CSV import                                                |
| Candidate logging in DB         | Log recommender candidates to a `recommendation_events` table for future calibration                                              |
| Gemini Pro tie-break            | When `scoresTied` and the Pro model is available, use it to break ties with a reasoning summary                                   |
| Score calibration               | z-score or price-bracket normalization on aspect scores; prevents budget and flagship phones from sharing the same absolute scale |
| `discover`-time candidate dedup | Cross-adapter dedup at `discover` time to avoid ingesting the same YouTube video via both channel-feed and direct-search paths    |

### P3 — Code-quality refactors

| Item                                    | Notes                                                                                                                                              |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `import type` consolidation             | Several service files use `import` where `import type` is sufficient; ESLint `@typescript-eslint/consistent-type-imports` could auto-fix           |
| Non-ASCII HTTP header lint rule         | An ESLint rule banning non-ASCII characters in string literals used as HTTP header values would have caught the Phase 2 em-dash bug at commit time |
| `getDb()` → `useDb()` rename            | `getDb` returns a singleton, not a factory; `useDb` better signals the DI pattern                                                                  |
| Recommender `session.ts` session expiry | Implemented in `scripts/db-prune.ts` (prunes inactive sessions > 90d in bounded 500-row batches)                                                   |
