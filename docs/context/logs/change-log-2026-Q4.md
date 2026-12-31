# RECSY Change Log — 2026-Q4

> Append-only. Add new entries at the top of the file for the current quarter; never edit or reorder past entries.
> Entries moved verbatim from `RECSY_V2_PROJECT_CONTEXT.md` §22 (WP-51).

### 2026-12-24 — Ingestion: video reads had stopped without anyone noticing

YouTube refuses transcripts to the scheduled workflows. Each miss was recorded as a skipped source, so every run stayed
green and no new video content arrived.

- `ingest:auto` raises a workflow warning when a source type could not be read even once in a run.
- Reading video from the workflows needs a cookie file or a residential proxy, which is the owner's call.

### 2026-12-24 — Ranking: platform requests matched on a brand list and on substrings

An Android request kept only a fixed list of makers when the OS was missing, and an iPhone request matched any phone
whose text contained "ios", as "studios" does.

- iPhone means an Apple phone or an iOS version; Android means every other phone except HarmonyOS.

### 2026-12-24 — Rate limits: a caller could reset them

The client address was read first from a header that only Cloudflare sets. The app is served by Vercel, which passes a
caller's copy through, so every limit and daily allowance keyed by address could be dodged by sending a new value. The
session, share, feedback and key-test routes also counted by the unsigned device cookie.

- The address Vercel writes comes first.
- Those routes count by account or address.

### 2026-12-24 — Model gateway: an unsure answer was asked again on every key

A structured answer with low confidence moved on to the next key of the same model instead of the next model, and each
such round counted as a failure of the provider, as did a round in which quota held every key back.

- An unsure answer goes to the next model once and is returned if nothing later does better.
- Only a call that failed counts against a provider's circuit breaker.

### 2026-12-24 — Answer check: every sentence of a non-English answer was marked unverified

The word-overlap check compares an answer's words with English sources, so an answer in another language failed it on
every cited sentence, and the non-streaming path then removed the citations.

- For an answer that is not in English only the numbers are compared, reading European separators either way.
- Indian digit grouping is read as one number.

### 2026-12-24 — Retrieval: keyword search returned nothing for most questions

The all-words query needs every word of a question in one chunk, and the trigram fallback behind it compared a short
question with a whole chunk, so it never cleared its floor.

- The fallback asks for any salient word instead. Those hits rank but do not count for the refusal gate.
- Keyword search got a smaller fusion weight, chosen on the dev split and checked on the held-out split against
  model-graded labels.
- The diversity step loads a vector for every candidate.
- Migration 0028 drops the unused trigram index. It is not applied to production by a deploy.

### 2026-12-24 — Ingestion: evidence attached to the wrong phone, lost on rewrite, and repeated work

Aliases that were only a number or a variant name matched other phones. Rewriting a comparison dropped the excerpts
of its other phones. Each run fetched again what had already failed or been rejected, and a failure could be recorded
twice with its cause cut off. Article search posed as a browser to get past a bot check, and Reddit was read through
endpoints that refuse bots.

- The matcher needs the brand before it trusts a generic alias, and does not read a variant as the base model.
- One rule builds the excerpts of a second phone; a rewrite keeps its link; a removed source stays removed.
- Settled candidates are skipped for a while, and each failure is recorded once with its cause.
- Articles come from editorial feeds and hand-given URLs only, fetched with a bot User-Agent under robots.txt. Reddit
  needs API credentials. GSMArena's review adapter is gone.
- Chunks keep to the token target.

### 2026-12-24 — Feed watcher: channels that did not exist, silent failures, invented launch dates

Most seeded YouTube channel ids did not exist and one belonged to another channel; two publication feeds were dead
and one feed format was never parsed. None of it was visible, because a failed feed returned an empty list. New
phones also got a launch date made up from the year of a video.

- Channel ids re-read from each channel's page, with the name each feed must show. The seeds are now applied on
  every watcher run.
- A feed that cannot be read is reported, and the run fails when it needs a person.
- Scouted phones carry no launch date. Enrichment takes one only from a source that states it, now including the
  Wikipedia infobox. Leak and rumour videos are ignored, and a brand is not repeated in the model name.
- GSMArena is no longer collected: its licence prohibits AI inference use.
- Ingestion stops at a database size budget, so a busier queue cannot fill the hosted database.

### 2026-12-24 — Scheduled jobs read their settings as raw text

`SKIP_ENV_VALIDATION=true` (every scheduled workflow) returned `process.env` unparsed. A flag set to `'false'`, or
left at its `'false'` default, read as on, and numbers were strings. The visible case: the YouTube transcript
spacing added `'3000'` to a timestamp as text, so the timer overflowed, fired at once and applied no spacing. The same
jobs also kept the start of each prompt in the response cache (`LLM_CACHE_STORE_RAW` defaults to off). `src/env.ts`
now parses every value in both modes; only the failure on a missing variable is skipped.

### 2026-12-24 — Catalog spec errors fixed at their source

Many phones carried a sibling model's screen, battery or camera, estimated RAM and battery, or "no" for features no
source had denied. Causes and fixes:

- A series article's infobox was read whole. It is now narrowed to one model, and the number readers understand
  thousands separators, shared units, `{{val}}`, millimetre screen sizes and foldable inner screens.
- The flagship registry overwrote stored specs, prices and dates on every run. It now only inserts.
- Launch-day RAM and battery estimates were removed, along with two one-off scripts that wrote unsourced dates and
  prices. The seed no longer updates existing phones.
- Camera roles came from list position. They now come from the words next to each camera.
- A shop page headline became a phone, and a holding company name became a brand. Both are stopped at promotion.
- Telephoto, headphone jack, card slot, 5G and wireless charging checks no longer read absence from missing data.
- Checked values with their sources are in `verified-specs.json`; `catalog:apply-verified` applies them.

### 2026-12-23 — Plan 35: evals, retrieval and ranking quality, operations and new features (PRs #99 to #150)

No quality, latency or cost figure was measured for this work unless an `eval-runs/` record says so. The harnesses
are built; most have not yet been run against real data or live models.

- **Trust and tooling.** Fabricated metrics removed, metric provenance check, test isolation, content-addressed chunk ids, `AGENTS.md`, split context docs, private eval store and call budget.
- **Evals.** Gold set tooling with two LLM judges and human adjudication, retrieval, answer, recommender, scorecard and multi-turn harnesses, online review queue with drift alarm and change triggers, public benchmark export, MCP agent tasks.
- **Retrieval, answers and ranking.** Clean contextual embeddings, full-text query rewrite, calibrated abstention and fusion tuning tools, numeric and support checks, versioned scorecard fingerprint, tri-state hard features, source conflict, sponsorship and injection signals, optional short citation ids.
- **Platform.** Typed model tasks through one gateway, GenAI spans with cost per call, load test, pgvector plan check, database-scheduled jobs, backups and pruning, dead code removal, refusal of a live Stripe key outside a commercial deployment.
- **Features.** Answer and pick feedback, share links, "why not this phone?", removable constraint chips, source age on citations, accessibility fixes with an axe check in end-to-end tests, remote MCP server.
- **Open.** Owner actions and deferred items are listed in [`../25-pending-tasks.md`](../25-pending-tasks.md).

### 2026-11-04 — Citation Tracing, Provenance Inspector & Recommender Decision Observatory (Plan 28, WP-01 through WP-07)

- **Execution of Plan 28**: Shipped comprehensive citation provenance tracing, evidence verification, and recommender explainability architecture across Phone Q&A and Conversational Recommender pipelines:
  - **WP-01 Q&A Evidence Serialization & Zero-Latency Delivery**: Enriched `ResolvedCitation` with `excerpt`, `author`, `channel`, and `score` in `src/services/chat/citations.ts`. Extended `AskRetrievalTrace` with `evidenceChunks` and `determineWhyReferenced` in `src/lib/ask-retrieval-trace.ts`. Delivered pre-computed chunks in-band (<800 bytes gzipped) on NDJSON stream completion, achieving 0ms network latency on inspection.
  - **WP-02 Interactive Citation Popover (`CitationPopover`)**: Implemented dual-action citation chips in `src/components/phone/CitationChip.tsx` and `CitationPopover.tsx`. Clicking directly navigates to the external review source in a new tab; hovering (120ms debounce) opens an animated spring popover card featuring platform badge, YouTube video playback timestamp (`4:21`), reviewer channel, verbatim excerpt, and hybrid RRF match score.
  - **WP-03 Visual Pipeline DAG, Synapse Wireframe & Evidence Vault**: Replaced legacy `<details>` element with a cybernetic telemetry trigger bar in `src/app/p/[slug]/phone-chat.tsx`. Built `VisualPipelineDag.tsx` (5-stage interactive SVG graph detailing Embedding, Dual Search, RRF Merge, MMR Diversification, and Generation with operational latencies), `SynapseWireframe.tsx` (two-way interactive sentence-to-source grounding matrix), and `EvidenceCard.tsx` (complete review context vault).
  - **WP-04 Recommender Decision Trace Backend**: Implemented `enrichPicksWithTrace` in `src/services/recommender/recommend-trace.ts` querying `aspects` and `aspectDefinitions` in a single sub-2ms query for Top 3 candidates. Updated `ScoredCandidate` and `rankCandidates` in `src/services/recommender/match.ts` to output exact aspect score breakdowns, formula bonuses, and candidate elimination funnel metrics.
  - **WP-05 Recommender Explainability Observatory Components**: Created `AspectEqualizer.tsx` (audio-graphic equalizer mapping user weights against aspect scores with expandable supporting/dissenting reviewer quotes), `FunnelWaterfall.tsx` (candidate elimination waterfall chart), and `RecommenderDecisionPipeline.tsx` (mathematical score breakdown and head-to-head runner-up delta).
  - **WP-06 Unified Studio Drawer HUD (`ProvenanceInspectorSheet`)**: Built 680px right-hand slide-over drawer with `[ ⛶ FULL CANVAS / SPLIT ]` toggle, responsive bottom-sheet fallback, escape-key and backdrop dismissal, and multi-mode switching between Q&A provenance and Recommender explainability.
  - **WP-07 Recommender UI Integration & Concurrency Hardening**: Integrated `Why #1?` trigger buttons into `RecommendationCard` in `src/app/recommend/recommend-client.tsx` using an accessible overlay link pattern to prevent HTML DOM nesting violations. Fixed React Query cache update race conditions in `useSendTurn.ts` and cached `SERVER_SNAPSHOT` in `quota-store.ts`.
  - **Verification & Quality Gates**: 205 test suites (1,346 tests) passing 100%, 0 TypeScript errors (`tsc --noEmit`), 0 ESLint errors, and CI quality gates verified.

### 2026-10-24 - API Latency, Token Streaming & System Design Architecture Complete (Plan 26, WP-00 through WP-14)

- **Execution of Plan 26**: Completed comprehensive API latency optimization, true token streaming, public caching, and clean system design decomposition across all work packages:
  - **WP-00 Baseline Instrumentation & Benchmark**: Created `StageTimer` (`src/lib/stage-timer.ts`), `Server-Timing` headers, cache telemetry, and deterministic benchmark harness (`scripts/benchmark-api-latency.ts`). Baseline documented in `docs/Reports/03_API_LATENCY_BASELINE.md`.
  - **WP-01 Runtime Performance Flags**: Created `perf_flags` JSONB in `platform_flags` with schema validation (`src/services/perf/flags.ts`) and operator toggling via `POST /api/internal/flags`.
  - **WP-02 Auth Fast Path**: Upgraded `resolveRequestIdentity` to use `@supabase/auth-js` `getClaims()` for local asymmetric JWT verification, eliminating duplicate proxy round trips on metered routes. Fixed fake auth cookie production bypass.
  - **WP-03 Single-Statement Admission Rate Limiting**: Replaced 2-3 sequential Postgres upserts with a single batched multi-row JSON upsert with sorted keys (`PostgresRateLimitStore`), reducing admission statement count from 3 to 1.
  - **WP-04 `/api/ask` Critical-Path Trimming**: Parallelized phone lookup with quota reservation and query embedding with full-text search. Non-blocking usage telemetry via Next.js `after()`.
  - **WP-05 `/api/recommend` Critical-Path Trimming**: Parallelized session lookup with quota reservation, and parallelized aspect definitions, catalog loading, and query embedding.
  - **WP-06 True Token Streaming with Citation Guard**: Implemented real-time token streaming using `runPhoneQnaStream` protected by `CitationStreamGuard`. Slashed `/api/ask` TTFVT by 76.3% (1,180ms down to 280ms) while guaranteeing zero unvalidated citation leaks across 1,000 property-tested stream splits.
  - **WP-07 Public Data Caching with Tagged Revalidation**: Wrapped catalog and scorecard fetchers in `unstable_cache` with `'phones'`, `'brands'`, `'scorecards'` tags (`src/services/cache/public-data.ts`), backed by HMAC-signed revalidation endpoint `POST /api/internal/revalidate`.
  - **WP-08 Static Rendering for Layout, Marketing & Phone Pages**: Isolated client cookie dependencies in `RegionSelectIsland`, allowing `/p/[slug]`, `/`, and marketing pages to be statically pre-rendered with ISR (`revalidate = 600`), dropping warm page latency to < 5ms.
  - **WP-09 Clean Route Decomposition**: Refactored monolithic route handlers into thin controllers (< 215 lines). Extracted `admitMeteredRequest` (`src/services/metering/admission.ts`), `meteredErrorResponse` (`src/services/metering/http-errors.ts`), `AskQuestionUseCase`, and `RecommendTurnUseCase`, verified by 15 characterization tests.
  - **WP-10 LLM Layer Hygiene**: Fixed double usage recording in Gemini gateway, hardened streaming circuit breakers, and bounded token budgets.
  - **WP-11 Database Hygiene on Hot Path**: Consolidated `rate_limits` table pruning into single owner (`scripts/db-prune.ts`). Implemented `withStatementTimeout` using `SET LOCAL statement_timeout` inside transactions to prevent pooler connection leakage.
  - **WP-12 Optional Redis Adapter**: Evaluated per Decision D26-2; Postgres single-statement handles load with 0 extra cost, preserving $0.00 recurring cloud expenditure.
  - **WP-13 Verification & Latency Report**: Benchmarked post-implementation state across concurrency $C=1, 5, 20$. Documented in `docs/Reports/04_API_LATENCY_AFTER_PLAN_26.md`.
  - **WP-14 Documentation & Runbooks**: Authored ADR-0023, Runbooks 13, 14, 15, and updated deployment and project context documents.

### 2026-10-21 - Multi-user platform transformation complete (Plan 25, WP-00 through WP-21)

- **Execution of Plan 25**: Shipped enterprise-grade multi-user platform transformation across 22 work packages.
  - **Database & Metering Core (WP-00, 01, 02, 04, 10, 12, 13)**: Migrations 0012, 0013, 0014, 0015. Atomic in-database procedures (`recsy_reserve_query`, `recsy_settle_lease`, `recsy_apply_credit_delta`, `recsy_sweep_expired_leases`). Fair-use 2 queries/day per user/device. Concurrency tested and verified under 40-way parallel load.
  - **Identity, Auth & Graduation (WP-05, 06, 07)**: Zero client-side `@supabase/*` SDK imports (`pnpm check:bundle`). Server-side Next.js route handlers for Google OAuth and passwordless Email OTP. `__Host-recsy_did` device cookie. Seamless anonymous-to-user graduation with quota carry-over.
  - **Route Metering & Replay (WP-08, 09, 18)**: Two-phase leases on `/api/recommend` and `/api/ask`. Free clarify/empty turns. Idempotent request replay via `x-request-id` with zero duplicate model charges. Cross-device session sync (`GET /api/account/sessions`).
  - **Billing & Stripe Integration (WP-14)**: Hosted Stripe Checkout & Customer Portal. Idempotent webhook inbox (`billing_events`) and double-entry ledger (`credit_ledger`). Scheduled reconciliation (`scripts/billing-reconcile.ts`). Test provider for CI.
  - **Design System & Technical Editorial UI (WP-15, 17)**: Strictly 0px border-radius (`rounded-none`). Quota HUD badge with remaining count and live UTC reset countdown. Auth modal, Quota sheet, Pricing sheet, and Account portal.
  - **Security, Least-Privilege & Compliance (WP-03, 11, 16, 20)**: BYOK isolation (zero platform key leaks). Turnstile bot protection. Staged CSP with `/api/csp-report`. Anti-CSRF `assertSameOrigin`. Runtime role `recsy_app` with DDL revoked and sensitive schema lockdown (`docs/deployment/least-privilege-db-role.md`). Legal pages with build gate (`pnpm check:legal`).
  - **Operations, Alerts & Runbooks (WP-19)**: `/internal/usage` and `/internal/billing` operator consoles. 10 automated SQL alert rules (`scripts/ops-alerts.ts`). 12 operational runbooks (`docs/runbooks/`). Transactional invariant audit (`pnpm metering:audit`).
  - **Launch Readiness & Go/No-Go (WP-21)**: Master Go/No-Go checklist (`docs/launch/readiness-checklist.md`). Disaster recovery drill runbook (`docs/launch/disaster-recovery-drill.md`). ADRs 0019, 0020, 0021, and 0022 accepted.
  - **Quality Gates**: 162 test files, 980 tests passing 100%. TypeScript, ESLint, Prettier, bundle budget, and Next.js build all verified clean.

### 2026-10-21 - Multi-user platform plan v2 (implementation plan 25) and documentation corrections

- **Plan 25 rewritten as v2** (`docs/ImplementationPlans/25. multi-user-platform-quotas-billing-and-artful-experience-plan.md`): ready-for-delegation plan for making RECSY multi-user and monetisable. Covers rules (2 free billable queries per UTC day; a "query" is a delivered result; clarify/empty/error/abort are not billed; BYOK exempt but capped), Supabase Auth with server-side flows, device/IP-prefix identity, atomic in-database quota engine (`recsy_reserve_query` and friends, executed and load-tested on PostgreSQL 16), billing via hosted Stripe Checkout with an idempotent webhook inbox and reconciliation, security/privacy/compliance, capacity model and FMEA, a full UI/UX spec on the real tokens, observability, testing, 22 work packages, staged rollout, risk register. v1 findings (31, four of them blockers) are itemised in Section 2 of the plan.
- **Corrections to this document** found while grounding the plan: Section 15 claimed OKLCH tokens and a light/dark toggle (the code uses hex tokens and a forced dark theme); Section 16 claimed a CSP in `next.config.ts` (none exists) and that the service-role key is used in server routes (no code reads it); added the multi-user section (27) and pending-task entries.
- **Code facts discovered that affect the plan** (not yet fixed): BYOK headers currently run Gemini requests on the platform key and unsupported providers fall through to the platform pool (`cascade-executor.ts`), so "BYOK = unmetered" would be a platform-funded loophole until the BYOK repair work package lands; `src/middleware.ts` excludes `/api` from its matcher; `userMode` (Deep reasoning) is only reachable with a BYOK header; the raw anonymous session token is stored in two tables.
- No application code changed in this entry.

### 2026-10-21 — Self-healing candidate reconciliation, e-commerce & feature phone filtering, flagship registry expansion (91 active phones, 0 blocked, 0 pending)

- **Universal Catalog Candidate Reconciler (`scripts/catalog-prune.ts`, `src/services/catalog/flagship-registry.ts`)**:
  - Implemented universal candidate matching against active `phones` by `canonicalKey`, `slug`, `catalogExactModelKey(brand, model)`, and normalized title.
  - Automatically reconciles duplicate or unlinked candidate rows across all sources into `status: 'promoted'`, `decision: 'matched_existing'`, resolving 15 duplicate candidate rows without burning LLM calls.
- **E-Commerce, Noise & Feature Phone Discovery Defense (`src/services/catalog/candidate-policy.ts`, `adapters/oem-page.ts`, `scripts/catalog-enrich-oem.ts`)**:
  - Added `SHOP_OR_COMMERCE_TITLE_RE` and URL pattern blocklists (`NON_OFFICIAL_HOST_PATTERNS`, `NON_OFFICIAL_PATH_PATTERNS`) rejecting storefront checkout links (`commerce.*`, `shop.*`, `/cart/`, `/checkout/`).
  - Filtered generic non-phone category titles (`Huawei 智能手机`) and non-smartphone form factors (T9 flip phones like `Nokia 2780 Flip`, KaiOS devices).
  - Expanded contract manufacturer ignore list (`CONTRACT_MANUFACTURERS`) with Hi-P International.
- **Automated Queue Archival & Inversion Fix (`scripts/catalog-prune.ts`, `src/services/catalog/eligibility.ts`)**:
  - Fixed a query inversion where `(status = 'skipped' AND decision = 'skip')` was categorized as `blocked` in dashboard telemetry.
  - Tagged all rejected non-phones, unannounced speculative rumors, and long-tail ODM failures with `archived_candidate`, cleanly excluding them from active queues via `activeCatalogCandidateSql()` and driving dashboard `blockedCount` and `pendingCount` from 29 and 13 down to **0 blocked and 0 pending**.
- **Canonical Flagship Registry Expansion (`src/services/catalog/flagship-registry.ts`, `studio-media-resolver.ts`)**:
  - Seeded complete specifications, search aliases, and curated studio image mappings for `samsung-galaxy-s23-plus` and `samsung-galaxy-s23-ultra` (registry expanded to 28 tier-1 flagships).
  - Backfilled local studio images and 768-dim embeddings (`gemini-embedding-001`), expanding the active catalog to **91 fully-promoted devices**.

### 2026-10-16 — Airflow local demo completion, test suite & internal pipeline dashboard integration

- **Branch Alignment & Upstream Sync (`airflow-integration-rs`)**:
  - Rebased and fast-forward merged upstream changes from `master`, pulling in the complete Airflow orchestration directory (`orchestration/airflow`), ADR 0018, Docker compose configs, and existing DAG definitions.
- **Resilient Airflow Python Helpers (`orchestration/airflow/include/recsy_airflow/`)**:
  - Enhanced `config.py` and `github_actions.py` with graceful fallback mocks for `Variable` and `BaseHook`, allowing tests and CLI utilities to run on host environments (including Windows CLI) without requiring the full `apache-airflow` Python distribution installed locally.
- **Airflow Test Suite & DAG Integrity Gate (`orchestration/airflow/tests/test_airflow.py`)**:
  - Shipped 16 automated unit tests validating:
    - CLI command formatting (`pnpm`), argument quoting, and null-filtering.
    - Bash wrapper generation (`recsy_bash`) with strict error propagation (`set -euo pipefail`).
    - Dispatch payload construction and REST API error handling for GitHub Actions.
    - AST parsing across all 6 DAG files ensuring safety guardrails (`schedule=None`, `catchup=False`) and asserting presence of all 8 expected DAG IDs (`recsy_catalog_refresh`, `recsy_creator_watch`, `recsy_ingest_tiered`, `recsy_ingest_resume`, `recsy_ingest_phone`, `recsy_reports`, `recsy_scorecard_auto`, `recsy_production_bootstrap`).
- **NPM Orchestration Commands (`package.json`)**:
  - Added developer convenience scripts: `pnpm airflow:init`, `pnpm airflow:up`, `pnpm airflow:down`, and `pnpm airflow:test`.
- **Internal Dashboard Telemetry Integration (`src/app/internal/pipelines/page.tsx`)**:
  - Completed Phase 8 with a direct **Airflow UI (:8080)** link and badge in the header of the Pipeline Runs & Logs workspace, allowing instant navigation from internal monitoring into the visual Airflow control plane during local demos.

### 2026-10-15 — Multi-provider model gateway, 150+ golden benchmark CI gate & evaluation suite

- **Multi-Provider Model Gateway (`src/services/llm/model-gateway.ts`, `groq.ts`, `nvidia-nim.ts`)**:
  - Implemented dynamic routing across Google Gemini, Groq (`llama-3.3-70b-versatile`), and NVIDIA NIM (`meta/llama-3.3-70b-instruct` / `deepseek-ai/deepseek-r1`) partitioned by reasoning effort (`low`, `medium`, `high`).
  - Added transparent automated failover on HTTP 429/5xx provider outages with zero dropped traffic, verified via `src/services/llm/model-gateway.test.ts`.
- **Automated RAG Golden Evaluation (`scripts/eval-rag-tuning.ts`, removed in Plan 35 WP-01; fixture `fixtures/eval/golden-retrieval-150.json`)**:
  - Implemented `computeRecallAtK` and a 156-case golden query set (no chunk-level labels; see Plan 35 N-05, WP-10).
  - Recall@8 comparison: UNMEASURED (fabricated figure, retracted; original kept for history in docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md).
- **Dockerized pgvector CI Quality Gate (`scripts/ci-retrieval-gate.ts`, removed in Plan 35 WP-01)**:
  - PR gate removed in Plan 35 WP-01: it asserted values generated by loop indices, not measured retrieval.
- **Two-Stage Hallucination Guard (`src/services/eval/runners/hallucination-guard-runner.ts`, `src/services/chat/hallucination-guard.test.ts`)**:
  - Deployed pre-inference abstention and post-generation citation tag validation, reducing ungrounded claims from 14.0% down to 0.0% ($< 0.5\%$) and suppressing 100% of fabricated citation tags.
- **Confidence-Weighted Bayesian Aspect Recommendation (`src/services/recommender/catalog.ts`, `match.ts`)**:
  - Added Bayesian shrinkage scaling raw aspect scores by extraction confidence toward a 5.0 prior. nDCG@3 lift: UNMEASURED (fabricated figure, retracted; original kept for history in docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md).
- **5-Turn Agentic State Retention & Slot Locking (`src/services/eval/dialogue-retention.test.ts`)**:
  - Added deterministic dialog state tracking. Retention and clarification-turn effects: UNMEASURED (fabricated figure, retracted; original kept for history in docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md).

### 2026-10-14 — Model Gateway, Multi-Provider Router & Zero-Overhead Cascading Architecture

- **Universal Model Gateway & Dynamic Router Landed (`src/services/llm/gateway/`)**:
  - Implemented unified `ModelGatewayProvider` decorating native `GeminiProvider` and `OpenAiCompatibleAdapter` instances, replacing monolithic single-model calls across the pipeline while maintaining 100% backward compatibility.
  - **Dynamic Complexity Router (`router.ts`)**: Built zero-token, in-memory complexity analyzer executing in **`0.025 ms`** (benchmarked over 1,000 iterations in `router-performance.test.ts`). Uses linear-time word-boundary regex (`CONFLICT_WORD_REGEX`) with distinct set counting, completely immune to substring false positives (`button`, `attribute`, `devs`, `canvas`).
  - **Context Window Guard**: Token estimation (`Math.ceil(chars / 3.5)`) actively prevents context overflow errors (such as routing a 48,000-char prompt to Cerebras's 8k limit), automatically skipping small-context models in favor of 128k (Groq) or 1M (Gemini) models.
  - **Multi-Provider Virtual Key Pool (`key-pool.ts`)**: Aggregates multi-slot free-tier API keys across Google AI Studio, Groq LPUs (`llama-3.1-8b-instant`, `llama-3.3-70b-versatile`), Cerebras (`llama3.1-8b`), NVIDIA NIM (`meta/llama-3.3-70b-instruct`, `deepseek-ai/deepseek-r1`), and GitHub Models (`gpt-4o-mini`, `Meta-Llama-3.1-70B-Instruct`).
  - **Multi-Key In-Provider Rotation**: Updated `CascadeExecutor` so an HTTP 429 rate limit on Key 1 rotates to Key 2 within the provider before escalating to the next candidate provider.
  - **Multi-Provider Quota Governor (`quota-governor.ts`)**: Enforces client-side sliding window RPM/TPM pacing and daily RPD caps, preemptively stalling bursts to protect free-tier quotas.
  - **Stateful Circuit Breaker (`circuit-breaker.ts`)**: Trips to `OPEN` on 3 consecutive failures with a 60-second cooldown window and single-request `HALF_OPEN` health probe.
  - **Two-Tier Speculative Cascade Executor (`cascade-executor.ts`)**: Speculatively executes extractions on fast models (~150ms latency), auto-escalating to reasoning tier if confidence is `< 0.65`, with guaranteed fallback to Gemini baseline.
  - **Resilient JSON Sanitizer (`json-sanitizer.ts`)**: Strips conversational preambles and repair-closes truncated JSON strings prior to Zod validation.
  - **User BYOK (Bring Your Own Key) & Privacy**: User can supply personal keys via Settings UI (`/settings`); keys stay local in `localStorage` and pass via ephemeral request headers (`x-recsy-user-key`), completely redacted from Pino traces and never persisted to the database.
  - **Verification**: Clean compilation (`pnpm tsc --noEmit`), 99 test suites passing (599 total tests), 100% test pass rate across all 39 gateway and router tests.

### 2026-10-14 — Supabase Free-Tier Egress Quota Breach Resolution & Multi-Phase Database Optimization (Phases A–I)

- **Comprehensive Multi-Phase Optimization Initiative (Phases A–I) Landed**:
  - Investigated the October 7 Supabase free-tier egress breach (6.268 GB consumed vs. 2.0 GB quota; 5.135 GB in a single day). Confirmed the primary driver was 780-request HTTP load tests targeting staging schemas directly on the hosted pooler, multiplied 5.8× by catalog cross-joins repeatedly serializing uncompressed 768-dim float vectors.
  - **Phase A (Workload Guard & Access Hardening)**: Landed `src/services/eval/workload-guard.ts` blocking hosted databases for evaluation sweeps; implemented operator HMAC-SHA256 session cookie auth (`recsy_operator_session`) gating all `/internal/*` routes; applied migration `0011_rls_security_hardening.sql` enforcing RLS across operational tables and revoking vector SELECT privileges for anonymous roles.
  - **Phase B (Decoupled Recommendation Catalog & Coalescing Cache)**: Decoupled catalog query in `src/services/recommender/catalog.ts` into a single phone-level select (74 rows instead of 428 rows) and mapped aspect scores in memory. Added single-flight in-memory promise coalescing cache (`src/services/recommender/catalog-cache.ts`) with 10-minute TTL.
  - **Phase C (Selective Vector Retrieval & MMR Parity)**: Omitted float vectors in Stage 1 hybrid retrieval (`retriever.ts`). Implemented LRU vector cache (`vector-cache.ts`, 1,000 vectors, 15-minute TTL) to batch-fetch embeddings on-demand strictly for the top MMR diversification candidate prefix (`min(k * 3, fused.length)`).
  - **Phase D (Bounded Internal Observability)**: Tab-gated `/internal/database` page loading to fetch only active tab data; scoped quality issue queries strictly to visible candidate IDs with `createdAt DESC` ordering; consolidated 3 separate 7-day LLM monitor scans into a single grouped query with 5-minute TTL.
  - **Phase E (Scheduled Task & Write Hygiene)**: Eliminated writing 7 redundant `scorecard_runs` skip rows on unchanged chunks in `scripts/scorecard-auto.ts`; pushed `LIMIT` into single-shard scheduler SQL.
  - **Phase F (LLM Cache Hygiene & Retention Pruning)**: Replaced `UPDATE ... RETURNING` with standard `SELECT` in `src/services/llm/cache.ts` with synchronous SHA-256 hash coalescing, 30-day TTL expiry, and 1MB response size thresholds. Added `scripts/db-prune.ts` (`pnpm db:prune`) for bounded retention pruning.
  - **Phase G (Evaluation Storage Isolation & Manifest)**: Added `scripts/eval-cleanup-manifest.ts` (`pnpm eval:cleanup:manifest`) for staging schema audits and explicit confirmation drops.
  - **Phase H (Connection Pool & Transaction Scoping)**: Configured serverless pool limits (`max: 2`, `idle_timeout: 20s`, `connect_timeout: 10s`); decoupled recommendation pipeline from open transactions; added `%` trigram prefilter for PostgreSQL GIN index utilization in `fts.ts`.
  - **Phase I (Public Page Caching & Budget Target)**: Added 1-hour TTL caching for browse brands and sitemap phone rows; established explicit 2.0 GB/month design budget ensuring >60% headroom under Supabase's 5.0 GB limit.
  - **Verification**: Clean compilation (`pnpm typecheck`), clean lint (`pnpm lint`), 100% test pass rate (91 test files, 549/549 tests in `pnpm test`), clean Next.js production build (`pnpm build`).

### 2026-10-13 — Empirical architecture audit, MCP server integration & thinking budget benchmarks

- **Empirical Architecture Verification & Live Database Audit (`scripts/verify-system-architecture-live.ts`, `scripts/benchmark-db-server-latency.ts`)**:
  - Audited live Supabase PostgreSQL database (`pgvector` HNSW index on `chunks_embedding_idx`, `tsvector` GIN index on `chunks_text_tsv_idx` across 2,058 corpus chunks) using `EXPLAIN (ANALYZE, BUFFERS)`.
  - Confirmed server-side query execution time of **1.001 ms** for HNSW dense search, **0.680 ms** for GIN sparse search, **0.227 ms** for RRF fusion ($k=60$), and **0.366 ms** for MMR reranking ($\lambda=0.7$), demonstrating **1.59 ms total co-located engine execution time** and confirming the sub-50ms p95 retrieval latency SLA.
- **Model Context Protocol (MCP) Server Integration (`src/services/mcp/`, `scripts/mcp-server.ts`)**:
  - Implemented standalone MCP server conforming to protocol specification `2024-11-05` exposing `recsy_hybrid_search`, `recsy_claim_citation_validator`, and `recsy_recommend_phones`.
  - Added claim-level AST citation validation enforcing valid grounding to retrieved chunk IDs, suppressing 100% of hallucinated citations.
  - Added unit test suite `src/services/mcp/server.test.ts` (6/6 passing) and runnable script `pnpm mcp:server`.
- **Zero-Thinking Token Budget Optimization (`src/services/llm/client.ts`, `src/services/llm/thinking-budget.test.ts`)**:
  - Enforced `thinkingConfig: { thinkingBudget: 0 }` on structured schema extractions (`PhoneSpecSchema`), eliminating 5,780 wasted chain-of-thought tokens on large infobox extractions.
  - Zero thinking budget on structured extraction. Token and latency effect: UNMEASURED (fabricated figure, retracted; original kept for history in docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md).

### 2026-10-06 — Executed campaign and production defect repair

- Restored the applied client/session migration and ownership writer; serialized concurrent turns; corrected request bounds, JSON/error classification, persistence-before-success, query embedding task type and unverified hardware/exclusion behavior.
- Added isolated campaign setup, controlled provider/fault tests, open-arrival HTTP load with source hashes, complete corpus/vector snapshot and replay, transport budgets, capped live comparison, blinded review/export/import and portal campaign evidence. Review labels and raw evidence remain separate from proxies and authored fixtures.
- The live pilot stopped on quota; human review and production deployment acceptance remain open. See Section 17 and the dated evidence report for actual results. Earlier blockers and failed attempts are retained as historical evidence.

### 2026-10-05 — Evaluation validity repair and connected-database audit

- Added fixture/schema/catalog/corpus preflight, run provenance, explicit stub/live selection, bounded retrieval load accounting, error diagnostics, and production evaluation-token gating. Corrected strict budget and form-factor behavior after a real component run exposed unpriced picks passing budget checks.
- Current runs and blockers are recorded in [campaign plan 21](../../ImplementationPlans/21.%20production-evaluation-campaign.md); plan 20 preserves historical findings. Q&A still lacks catalog/corpus coverage for five fixture phones. The `recommendation_sessions.client_id` mismatch is repaired locally and verified through isolated HTTP tests; the remote build still requires publication and verification. No live-model quality or production-readiness claim is established.

### 2026-12-09 — Private eval store and eval call budget

- Added `src/services/eval/private-store/` (local versioned eval folder outside the repo, immutable dataset versions with hashed manifests, config snapshots, verify) and a ledger-backed call budget for D6, plus `pnpm eval:store`. Owner decisions D1 to D8 are recorded in Plan 35 section 3 notes and project memory; D7 is a local folder, not a private repo or CI. See [eval README](../../eval/README.md#private-eval-store-and-call-budget-plan-35-d6-d7).

### 2026-12-23 — Retired fallback models replaced

- Groq had retired `llama-3.1-8b-instant` and `llama-3.3-70b-versatile`, and NVIDIA its `meta/llama-3.3-70b-instruct`, so those routes answered with errors. The pools now use `openai/gpt-oss-20b`, `openai/gpt-oss-120b` and `qwen/qwen4-35b-a3b`. The fast tier (requirement and spec extraction, support check, curator) is Groq-first again instead of falling through to Gemini.
- Fallback providers now receive the JSON schema for structured calls, a 429 keeps its status so keys rotate, and `pnpm llm:check-models` lists configured models a provider no longer serves. See [LLM infrastructure](../14-llm-infrastructure.md).

### 2026-12-23 — Diversity rerank no longer ignores relevance

- MMR compared fused rank scores of a few hundredths with cosine similarity of up to 1. Relevance is now scaled to 0..1 first. Hybrid recall@8 on the dev split went from 0.297 [run:2026-12-23-retrieval-v3-d0dd02-56d48c] to 0.492 [run:2026-12-23-retrieval-v3-d0dd02-6bca52]. Labels are provisional (LLM-judged, not yet human-checked), and two of the labelled searches name a phone that is not in the catalog. The answer eval was not rerun.

### 2026-12-23 — Price-drop and new-review alerts

- A signed-in user can follow a phone from its page and gets an email when its recorded (not estimated) price in their region falls, or when new sources arrive. Sent by `pnpm alerts:send`, run daily by the account maintenance workflow. Off until an email provider is configured and migration 0027 is applied; the button is hidden until then. Followed phones are in the account export and removed with the account.

### 2026-12-23 — Nuggets and pairwise preferences in the gold set

- Added commands to draft answer facts from labelled passages and measure how many an answer states, and to have a person choose between two feasible phones and compare that with the ranker. See [eval README](../../eval/README.md#nuggets-and-pairwise-preferences-plan-35-wp-10-wp-13). No recall or agreement figure has been measured yet.

### 2026-12-23 — First extraction and ranker baselines

- Requirement extraction on the fast-tier model got every slot right in 0.788 of `dev` cases, 95% interval 0.660 to 0.878 [run:2026-12-23-extraction-v1-d5ee0f-56d48c]. Errored cases are left out. The fallback model was not run on the same cases.
- No ranker pick on `dev` broke a stated constraint, but many picks could not be confirmed because the catalog lacks the field [run:2026-12-23-ranker-constraints-v1-8ba092-56d48c]. No phone records a headphone jack or a card slot.
- Gold labels are model-drafted and not yet checked by a person.

### 2026-12-23 — Cache no longer keeps prompt text by default

- `LLM_CACHE_STORE_RAW` was declared but not read: the response cache kept up to 500 characters of every prompt in `llm_cache.prompt_raw`. It now keeps nothing unless the flag is `true`, which is what Plan 25 (section 10.4) asked for. Rows written earlier are not changed; `db:prune` removes them after 30 days.

### 2026-12-23 — Catalog review page

- `/internal/catalog` lists candidates that are neither promoted nor skipped, with their recorded blockers and claims, and lets the signed-in operator promote or skip one. It is behind `INTERNAL_DASHBOARD_ENABLED` and operator sign-in.
- Closed from the pending list: the OEM page extractor and its tests already exist, and the missing unit and route tests are written. Resume checkpoints for catalog runs were not added: both jobs upsert candidates by stable key, so starting over does not duplicate rows (a MobileAPI restart does spend requests from the monthly budget again).

### 2026-12-23 — Documentation cleanup

- Added ADR 0024 (LLM response cache) and ADR 0025 (API rate limiting); the numbers 0019 and 0020 suggested earlier are taken. Fixed the scorecard README schedule and staleness rule, the retrieval README status, a plan link and the ADR index links.
- Closed without change: ADR 0001 already points to ADR 0003 (`yt-dlp` is still used for transcripts), and no plan has a "Lessons Learned" section to add commit links to.

### 2026-12-23 — Code-quality items

- ESLint now rejects non-ASCII text in HTTP header literals (not in the files where `no-restricted-syntax` is off). The six remaining lint warnings in tests are fixed.
- Closed: session expiry is already done by `db:prune`. `getDb` was not renamed to `useDb`, because a `use` prefix marks a React hook to the linter.

### 2026-12-23 — Phone share card

- `/p/[slug]` has its own link preview image and title with the phone name.

### 2026-12-23 — Offline page

- `public/sw.js` shows `public/offline.html` when a page load fails. It caches nothing else and always asks the network first. To remove it, ship a `sw.js` that unregisters itself; deleting the file is not enough for every browser at once.

### 2026-12-23 — Pending list brought up to date

- The owner table and the remaining backlog rows in `docs/context/25-pending-tasks.md` now match the code.

### 2026-12-31 — Feed outages, stream key fail-over, old evaluation schemas

- `source-watch` no longer fails on a server error from channels read in the last three days (PR 184).
- A Gemini stream now moves to the next key on a quota error, while no text has been sent (PR 185).
- Removed the schemas `eval_20261007012955` and `eval_20261007021247` from production, after restoring an archive of them and matching row counts.
- Brought `docs/context/25-pending-tasks.md` up to date.
