# Phase status narrative (historical)

> The long "Status." narrative that used to sit at the top of `RECSY_V2_PROJECT_CONTEXT.md`, moved verbatim (WP-51).
> It is history, not current state. For current state read [`CURRENT_STATE.md`](../CURRENT_STATE.md).

> **Purpose.** This is the single source of truth for what RECSY v2 is, why it
> exists, how it works, and where it's going. It is a **living document** —
> every phase update edits this file. If a decision isn't captured here, it
> doesn't exist.

**Status.** **Continuous Source Expansion, Temporal Review Evolution & Bi-Directional Comparison System (Plan 29, 2026-11-12)** shipped: Unified multi-platform scout (`scripts/source-watch.ts`) concurrently harvesting 36 verified YouTube channels and 10 tech publication RSS feeds in ~24s with zero LLM calls and automated temporal categorization (`launch`, `long_term_6m`, `long_term_1y`, `comparison`); milestone-gated temporal query engine (`phones.milestones_scouted: text[]`) eliminating redundant searches and runner quota burn; Zero-I/O Fast Secondary Linking resolving the deduplication skip bug in ~5ms local SQL transactions; Entity-Constrained Chunk Association (`writer.ts`) preventing RAG cross-entity context poisoning by copying only chunks matching secondary phone aliases with `[COMPARISON EXCERPT]` tagging and reusing precomputed 768-D embeddings; Temporal-Stratified Scorecard Agent (`src/services/scorecard/agent.ts`) guaranteeing >= 2 retrospective/comparison passages in prompt context with Frontier AI Lab methodology rules (battery endurance superseding launch-day unboxings, value relative to current competition, software update stability over day-1 bugs); and automated 6-hourly `.github/workflows/source-watch.yml`. Passed all 19 ingest test suites (139 tests), 6 retrieval test suites (36 tests), 7 scorecard test suites (24 tests), and 0 TypeScript typecheck errors; see [Section 32](./32-source-expansion.md#32-continuous-source-expansion-temporal-review-evolution--bi-directional-comparison-system-plan-29). **Citation Tracing, Provenance Inspector & Decision Explainability Observatory (Plan 28, 2026-11-04)** shipped: Zero-latency in-band evidence delivery (<800 bytes gzipped) on NDJSON streaming and recommendation turn payloads, dual-action `CitationChip` (hover opens animated spring card with verbatim excerpt, author/channel, platform badge, video timestamp, and RRF match score; click navigates directly to source in new tab), Cybernetic Editorial Brutalism Studio Drawer (`ProvenanceInspectorSheet`) supporting both Phone Q&A and Recommender modes, interactive SVG Visual Pipeline DAG with live step latencies, Claim Synapse Matrix (`SynapseWireframe`) linking generated answer sentences to grounding review chunks, Evidence Vault (`EvidenceCard`), Multi-Aspect Equalizer (`AspectEqualizer`) matching user weights to reviewer consensus quotes (pros/cons), Funnel Elimination Waterfall (`FunnelWaterfall`), and Head-to-Head Runner-Up Delta (`RecommenderDecisionPipeline`). Passed all 205 test suites (1,346 tests) and clean TypeScript typecheck; see [Section 30](./30-citation-tracing.md#30-citation-tracing-provenance-inspector--artful-decision-explainability-engine-plan-28). **Multi-User Platform Transformation & Monetization (Plan 25, 2026-10-21)** shipped: fair-use query metering (2 free queries/day), credit packs, RECSY Pro subscriptions via hosted Stripe Checkout, atomic SQL metering core with two-phase leases (`recsy_reserve_query` and `recsy_settle_lease`), server-side Supabase Auth (zero client bundle SDKs), `__Host-recsy_did` device identity with anonymous graduation, brutalist technical editorial UI (`rounded-none`), Quota HUD, web security hardening (staged CSP, Turnstile, least-privilege `recsy_app` DB role), cross-device session history sync, operations telemetry (`/internal/usage`, `/internal/billing`), automated SQL alert rules, and 12 operational runbooks; see [Section 27](./27-multi-user-platform.md#27-multi-user-platform). **Command Center Quota Resilience, Free-Tier Safeguards & Workspace UX (2026-10-19)** shipped: fault-isolated per-project Gemini quota monitoring with Unified Key Roster, GitHub conditional ETag rate limit protection, 5-10m server-side memory caching with SWR fallback, in-memory aggregate metrics deriving candidate counts without redundant SQL, interactive `<InternalRefreshButton>` with visual feedback across all 5 internal workspaces, clickable KPI drill-downs with smooth-scroll filtering, and a decluttered 3-tab Evaluation Hub; see [Section 26 (Phase D)](./26-egress-quota-breach.md#phase-d-bounded-demand-driven-internal-observability). **Model Gateway & Multi-Provider Router Architecture (2026-10-14)** shipped: zero-overhead semantic router (< 0.03ms latency, 0.025ms microbenchmarked), virtual key pool (Groq LPUs, Cerebras, NVIDIA NIM, GitHub Models, Gemini), client-side RPM/TPM quota governor, per-provider circuit breakers, 2-tier speculative cascade executor, resilient JSON stripper, and zero-leak client BYOK with Fast/Deep mode toggle; guarantees 100% free-tier operation and eliminates reasoning quota waste; see [Section 14](./14-llm-infrastructure.md#14-llm-infrastructure). **Supabase Free-Tier Optimization & Database Hardening (2026-10-14)** shipped across Phases A–I, resolving the Oct 7 egress quota breach: `workload-guard.ts` blocks hosted DBs for synthetic sweeps, HMAC-SHA256 operator cookie auth on `/internal/*`, RLS migration 0011, decoupled catalog queries with 10-minute in-flight coalescing cache, selective MMR vector fetching, bounded observability, zero scorecard skip writes, read-only LLM cache with 30-day TTL expiry, serverless connection pool (`max: 2`), and batch retention pruning (`pnpm db:prune`). Projected egress is <1.0 GB/month (>60% headroom under 5.0 GB limit); see [Section 26](./26-egress-quota-breach.md#26-supabase-free-tier-egress-quota-breach-root-cause--comprehensive-optimization-architecture).
Phase 6 (Browse + faceted filter) **shipped (MVP)** — URL-driven
`GET` filters on `/browse` (brands, `min`/`max` MSRP, foldable from
`spec_json`), server-side Drizzle `where`, **no** client fetch for the list; see
[ADR 0008](../adr/0008-browse-filters-mvp.md) and [`docs/browse/README.md`](../browse/README.md).
Phase 5 (Conversational recommender) **shipped (MVP)** — `/recommend` multi-turn
intake, `POST /api/recommend` with cookie-backed `recommendation_sessions` /
`recommendation_turns`, Flash **structured** `UserRequirements` extraction +
clarify threshold, **aspect-weighted** ranking with budget / form-factor /
brand filters, optional **cosine bump** vs `phones.spec_embedding` after
`pnpm spec-embed:backfill`, explicit NFC/wireless-charging evidence gates,
**two-per-brand** diversity in the top three picks, strict constraint filtering
that returns no picks when no verifiable candidate fits, separate **rate limit**
from `/api/ask`, and `/browse` list. Unmodeled hard features/exclusions require
clarification. The client/session migration regression was repaired locally on
2026-10-06; controlled HTTP persistence/concurrency checks pass. The deployed
build has not been updated or verified; see Section 17 for remaining release gates.
**Living risk register:** §20 (feature & approach). **Still deferred:** Gemini
**Pro tie-break**, richer NLP on must-haves — see [ADR 0007](../adr/0007-recommender-mvp.md)
and [`docs/recommender/README.md`](../recommender/README.md).
Phase 4 (Aspect scorecard) **shipped (MVP)** — hybrid retrieval per
aspect with a **single combined query** from `query_prompts`, structured Gemini
extraction with chunk-id validation + one retry, automated daily batches via `scorecard:auto` (scheduler + chunk fingerprint + `scorecard_runs` telemetry; **2026-05-15** hardening: reschedule only after `updated > 0`, per-aspect skip rows — see [`docs/ImplementationPlans/automated-scorecard-generation.md`](../ImplementationPlans/automated-scorecard-generation.md)), neutral
rows when retrieval is empty, recency as a **confidence** bump only, and
`ScorecardSection` on `/p/[slug]` when aspects exist. **Calibration** (z-score /
price bracket) and **multi-query fusion** per aspect are explicitly deferred;
see [ADR 0006](../adr/0006-aspect-scorecard-mvp.md) and [`docs/scorecard/README.md`](../scorecard/README.md).
Phase 3 (Retrieval + phone pages) **shipped (MVP)** —
retrieval, IP-hashed `/api/ask` rate limiting, citation-tagged chat
with validation + retry, `/p/[slug]` UI, `pnpm retrieval:smoke`, **Playwright
E2E** (SSR phone page + mocked NDJSON ask), **tiered eval** (`docs/eval/README.md`,
`pnpm eval:retrieval`), and **optional LLM rerank** (`RETRIEVAL_LLM_RERANK`,
ADR [0005](../adr/0005-e2e-and-evaluation.md)) landed 2026-04-21. **`db:smoke`**
8/8; portability: `CREATE SCHEMA IF NOT EXISTS extensions` + `search_path` during
`db-setup` for vanilla Postgres CI. **Remaining polish:** token-true streaming
before citation validation; Tier-3 generative eval (live Gemini) stays manual /
scheduled. Phase 2 (Ingestion) **shipped** 2026-04-21. End-to-end
verified against live articles (10/10 smoke checks pass; 23 chunks
embedded at 768 dims, idempotent re-run confirmed). The YouTube
adapter has a full three-tier transcript fallback chain and iterates
ranked caption tracks until one yields segments; failures degrade
gracefully to a skipped-source telemetry row. Phase 1 (DB, data
model, seed corpus) and Phase 0 (scaffold, design system, service
skeletons) shipped 2026-04-21 and 2026-04-19 respectively.

**Catalog refresh and spec enrichment pipeline (2026-05-19, hardened 2026-05-26).** The automated catalog pipeline discovers phones broadly but promotes only candidates that pass strict source, dedupe, and `PhoneSpecSchema` gates:

1. **Wikidata discovery** - no LLM calls; finds recent released phone-like entities and stages them as `pending_review`.
2. **MobileAPI sync** - optional licensed source capped to the free-plan budget of 50 requests/month and 5 requests/minute; promotes only records complete enough for `PhoneSpecSchema`.
3. **Official OEM enrichment** - no LLM calls; fetches official product URLs and promotes complete T0 records.
4. **Wikipedia/GSMArena enrichment** - optional Gemini path; calls the LLM only after a real Wikipedia phone infobox or GSMArena page is found, then still validates through the same promotion gate.

Brand priority and latest-released ordering are enforced through `src/services/catalog/candidate-policy.ts`: Apple, Samsung, Nothing/CMF, OnePlus/OPPO/Realme, vivo/iQOO, Xiaomi/Redmi/POCO, Google/Pixel, Motorola/Moto, then later-priority brands. The policy also filters non-phones and combined titles and defers known unreleased phones instead of quarantining them as failed specs.

**Ops / automation (2026-05-14—15).** Tiered ingest cron (`.github/workflows/ingest-tiered.yml`) now runs a **four-shard matrix with `--tier all` on schedule** so launch-age **cold** phones are eligible every day (the prior day-of-week tier matrix only ran `cold` on Sundays while `pickPhones` filtered by tier, so an all–cold-tier catalog often produced **no picks** on weekdays). **Ingestion resumability** (2026-05-15): failed embed/curator steps write to `ingest_runs` with `error_code` / `stage`; hash pre-check skips redundant LLM on re-runs; `pnpm ingest:auto --resume-failed` and **`.github/workflows/ingest-resume.yml`** (03:20 UTC) retry quota failures, empty corpus, and legacy error text — see [§13](./13-ingestion-pipeline.md#13-ingestion-pipeline-mcp-style-adapters) and [`docs/ImplementationPlans/ingestion-resumability-and-intelligent-retry.md`](../ImplementationPlans/ingestion-resumability-and-intelligent-retry.md). Automated scorecard: **daily 02:17 UTC**, **20 phones max per run**, per-phone `next_scorecard_at` queue (+3 / +7 d reschedule, **24 h nudge** after new ingest chunks), chunk-fingerprint staleness skip — full detail in [§12](./12-aspect-scorecard.md#automated-batch-scheduling-scorecardauto). Hardening: **`markScorecardComplete` only when `result.updated > 0`**; staleness skip logs **seven** `scorecard_runs` rows. See [§22](../CURRENT_STATE.md#section-map) and [`docs/ImplementationPlans/automated-scorecard-generation.md`](../ImplementationPlans/automated-scorecard-generation.md).

**Optional Airflow orchestration (2026-06-10, completed 2026-10-16).** Airflow is available as an optional local/control-plane layer under `orchestration/airflow/`. It does **not** replace GitHub Actions as the production scheduler. DAGs are unscheduled by default (`schedule=None`, `catchup=False`) and either run existing `pnpm` scripts locally or dispatch the existing GitHub workflow files through the GitHub REST API. Shipped with dedicated automated AST/unit verification (`pnpm airflow:test`, 16 tests passing), package scripts (`airflow:init`, `airflow:up`, `airflow:down`, `airflow:test`), and direct link integration in the `/internal/pipelines` dashboard. See [ADR 0018](../adr/0018-optional-airflow-orchestration.md), [`orchestration/airflow/README.md`](../../orchestration/airflow/README.md), and [`docs/ImplementationPlans/15. airflow-integration-feasibility-and-implementation-plan.md`](../ImplementationPlans/15.%20airflow-integration-feasibility-and-implementation-plan.md).
