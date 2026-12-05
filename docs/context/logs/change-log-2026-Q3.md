# RECSY Change Log — 2026-Q3

> Append-only. Add new entries at the top of the file for the current quarter; never edit or reorder past entries.
> Entries moved verbatim from `RECSY_V2_PROJECT_CONTEXT.md` §22 (WP-51).

### 2026-09-27 — Google Pixel 10 & 11 Series Integration, Studio Media Backfill & Recommender Age Policy Enforcement

- **Google Pixel 10 & 11 Series Integration (`src/services/catalog/flagship-registry.ts`)**:
  - Registered 8 modern Google Pixel flagship devices across the 2025 and 2026 generational cycles (Pixel 10, Pixel 10 Pro, Pixel 10 Pro XL, Pixel 10 Pro Fold, Pixel 11, Pixel 11 Pro, Pixel 11 Pro XL, Pixel 11 Pro Fold).
  - Populated complete hardware specifications (Tensor G5 3nm & Tensor G6 2nm chipsets, 12–16GB RAM, all-50MP camera arrays, periscope zoom, up to 5,200mAh batteries with fast charging, and foldable specs).
  - Successfully synced into Supabase PostgreSQL, expanding active catalog from 59 to **67 active smartphones** (14 Apple, 17 Google, 24 Samsung, 5 OnePlus, 4 Nothing, 2 Xiaomi, 1 Motorola).
- **Studio Imagery & Vector Embedding Coverage**:
  - Mapped verified GSMArena studio URLs in `src/services/catalog/studio-media-resolver.ts` and backfilled local high-res renders to `public/phones/`. Verified **67/67 phones (100%)** have verified local studio imagery and `mediaStatus = 'local_ok'`.
  - Generated and stored 768-dimensional Gemini vector embeddings in `phones.spec_embedding` for all 8 new devices (**67/67 phones (100%)** embed coverage).
- **Recommender Age Policy & Recency Bias (`src/services/recommender/catalog.ts`, `match.ts`)**:
  - Loaded `launchDate` in `loadRecommendationCatalog`.
  - Enforced `MAX_RECOMMEND_PHONE_AGE_DAYS = 3.5 * 365.25` (~1278 days): Phones older than 3.5 years unconditionally fail hard filter validation in `passesHardFilters`, ensuring older phones remain in the database for browse and compare views but are never recommended in conversational recs.
  - Enforced `PREFERRED_RECOMMEND_PHONE_AGE_DAYS = 2.0 * 365.25` (~730 days): Contemporary phones released within the last 2 years receive priority recency boost in scoring, while phones between 2 and 3.5 years receive a progressive age penalty.
  - Added unit test coverage in `src/services/recommender/match.test.ts` and `src/services/catalog/flagship-registry.test.ts` (470/470 passing).

### 2026-09-27 — Canonical Flagship Registry, Self-Healing Discovery Scout, Wikidata 'mul' Language Code Migration & Lookback Expansion

- **Canonical Flagship Registry & Self-Healing Scout (`src/services/catalog/flagship-registry.ts`)**:
  - Implemented a canonical, schema-compliant registry for 18 recent flagship devices (Apple iPhone 15 series, Google Pixel 8 series / 8a / Fold / 9 Pro Fold, Samsung Galaxy S24 series / Z Flip6, OnePlus 12 / 12R / Open, Nothing Phone 2 / 2a).
  - Decoupled core mainstream flagships from fragile external web scraping and quota-sensitive LLM infobox parsing: `syncMissingFlagships(db)` audits database phone records, detects catalog omissions, and atomically upserts missing specifications, aliases, and promotion records.
  - Added CLI command `pnpm catalog:sync-flagships` (`scripts/catalog-sync-flagships.ts`) and integrated automated flagship self-healing directly into `scripts/seed/index.ts`.
  - Added unit test suite `src/services/catalog/flagship-registry.test.ts` (3/3 passing).
- **Wikidata Adapter Internationalization (`mul` Language Tag Support)**:
  - Fixed query failure in `src/services/catalog/adapters/wikidata.ts` where querying `wikibase:language "en"` returned raw QIDs (e.g. `Q122317241` for Pixel 8) because modern Wikidata editors tag non-translated English titles with `mul` (multiple languages).
  - Configured label service with `wikibase:language "en,mul,en-US,en-GB"` and expanded alias filters to `LANG(?alias) = "en" || LANG(?alias) = "mul"`.
  - Added priority contract assemblers (Foxconn `wd:Q463094`, Compal `wd:Q1121085`) to priority manufacturer bindings.
  - Chronologically sorted dated items before undated items to prevent undated historical entities from usurping `NOW()`. All 8 unit tests pass cleanly.
- **Brand Priority Elevation & Alias Expansion**:
  - Elevated Google from Rank 7 to Rank 3 (`rank: 3`) in `src/services/catalog/brand-priority.ts` (Apple #1, Samsung #2, Google #3, OnePlus #4, Nothing #5, Xiaomi #6, Motorola #7).
  - Added canonical alias `'Galaxy'` under Samsung to prevent model naming collisions.
- **Temporal Lookback Expansion**:
  - Expanded default temporal lookback window `sinceYears` from 2 to 4 years across `scripts/catalog-refresh.ts`, `scripts/catalog-auto.ts`, and `.github/workflows/catalog-refresh.yml`. In late 2026, a 2-year window (Sept 2024 cutoff) blindly omitted all 2023 and early-2024 flagships (Pixel 8 family, Galaxy S24 family, iPhone 15 family).
  - Raised default candidate limit from 150 to 300 candidates.
- **Live Database & Media Backfill Verification**:
  - Active catalog expanded from 41 to **59 verified smartphones** in Supabase PostgreSQL database across 7 tier-1 brands (14 Apple, 9 Google, 24 Samsung, 5 OnePlus, 4 Nothing, 2 Xiaomi, 1 Motorola).
  - Downloaded high-resolution studio imagery for all 18 newly added phones into `public/phones/`. Verified that **59/59 active phones (100%)** have verified local studio imagery and `mediaStatus = 'local_ok'`.
  - Backfilled 768-dimensional Gemini vector embeddings via `scripts/backfill-spec-embeddings.ts` for all 18 newly added phones (`spec_embedding IS NOT NULL` is 100% across all 59 phones).

### 2026-09-26 — Initial evaluation hub implementation (historical; claims corrected 2026-10-05)

- Added evaluation scripts, authored fixtures, dashboard, and `benchmark_runs` / `benchmark_results` persistence in migration `0008_cute_komodo.sql`.
- The original change note overstated dataset size, implementation scope, attribution validity, token/cost accounting, and load instrumentation. Current fixtures contain 30 personas and 15 trajectories / 37 turns, not 50 personas or 52 turns. NDCG@5, FSAR/AAR, ALCE entailment, ablation significance, event-loop lag, pool saturation, and `pnpm eval:stress` were not verified implementations. Use [the operator guide](../../eval/README.md) for actual commands and measurement boundaries.

### 2026-09-17 — Catalog enrichment unblocking, Nothing phone discovery & pipeline hardening

- **Reviewer Scout Candidate Enrichment**:
  - Populated `normalizedIdentityJson` and `rawCandidateJson` in `scripts/creator-watch.ts` for staged reviewer candidates so downstream pipelines can identify brand and model cleanly.
  - Expanded `TITLE_BRAND_HINTS` in `scripts/catalog-enrich-gsmarena.ts` to include `apple`, `google`, `nothing`, `samsung`, `sony`, and `cmf`, preventing null brand resolution from dropping candidates.
  - Added brand prefix stripping (`cleanCandidateModel`) and multi-source candidate release date extraction in `catalog-enrich-gsmarena.ts` so candidates are queued in proper brand-priority order.
  - Backfilled existing staged database candidate rows with valid normalized identity JSON.
- **Nothing Phone & Priority Brand Discovery**:
  - Enhanced Wikidata SPARQL query in `src/services/catalog/adapters/wikidata.ts` with a priority manufacturer UNION branch (`wd:Q110339215`) to capture phones lacking explicit release date properties.
  - Updated YouTube channel reviewer scout regexes in `src/services/ingest/adapters/youtube-channel.ts` to support alphanumeric Nothing and CMF devices (`(2a)`, `2a Plus`, `(3a) Pro`, `CMF Phone 1`) without regex word-boundary breakage on closing parentheses.
  - Added comprehensive test coverage in `src/services/ingest/adapters/youtube-channel.test.ts`.

### 2026-09-16 — Pipeline stabilization, autonomous flagship discovery & quota hardening

- **Autonomous Flagship Discovery (iPhone 18 Pro/Pro Max support)**:
  - **Wikidata SPARQL Adapter**: Updated `src/services/catalog/adapters/wikidata.ts` to include `wd:Q19723451` ("smartphone model"), coalesce announcement date `wdt:P6949` alongside publication/inception dates, and broaden temporal filtering so newly announced devices are discovered day-one without waiting weeks for hardware shipment dates.
  - **Creator-Watch as Autonomous Scout**: Upgraded `src/services/ingest/adapters/youtube-channel.ts` to detect uncataloged Tier-1 flagship review titles from top creators (MKBHD, Mrwhosetheboss) and stage them into `catalog_candidates` automatically for enrichment.
  - **Launch-Day Spec Relaxation**: In `src/services/catalog/spec-project.ts`, introduced launch-day relaxation for Tier-1 brands so missing battery mAh or RAM GB (customarily withheld by OEMs during keynotes) does not permanently quarantine new flagships.
- **Pipeline & Workflow Stabilization**:
  - **Canonical Keys Idempotency**: Refactored `scripts/backfill/canonical-keys.ts` to resolve identities by `(identity_type, external_id)` or `(source_key, external_id)` before inserting, eliminating Postgres Error 23505 unique constraint crashes forever.
  - **Ingest Result Honest Telemetry**: Removed `--fail-on-zero-success` from `ingest-tiered.yml`; updated `scripts/ingest-auto.ts` to record `status = 'unchanged'` in `ingest_runs` during steady-state deduplication rather than throwing non-zero exit codes.
  - **Creator Profile Feeds Repaired**: Repaired broken YouTube channel IDs in `creator_profiles` (MKBHD, Mrwhosetheboss, Dave2D) via database maintenance script.
  - **Inactivity Keep-Alive Workflow**: Added `.github/workflows/keepalive.yml` to prevent GitHub Actions from automatically disabling scheduled workflows after 60 days without repository commits.
- **Strict Free-Tier Budget Compliance**:
  - **MobileAPI**: Hardened inter-request pacing to a minimum 13,000ms delay (<= 4.6 req/min) and added a weekly 5-request micro-budget to `catalog-refresh.yml`, ensuring monthly consumption stays safely under 30 requests of the 50 request free limit.
  - **Gemini**: Enforced 5 RPM pacing, rotated across all 4 keys, and enabled LLM response caching.

### 2026-09-24 — Ingestion adapter exclusion fix, Wikidata priority brand discovery, Samsung devices promotion & scorecard generation

- **Ingestion Pipeline Multi-Source Fallback Unblocked (`scripts/ingest-auto.ts`)**:
  - Fixed critical bug where injecting queued crawl candidates (e.g. YouTube URLs from `creator_watch`) restricted `adapterTypes` to `['youtube']` only.
  - When YouTube videos lacked captions or hit timedtext rate limits, `article` (DuckDuckGo search) and `reddit` adapters were completely suppressed, producing 0 chunks and marking phones as `failed`.
  - Removed `adapterTypes` constraint so orchestrator executes injected candidates on their adapter while running full discovery on remaining adapters, guaranteeing multi-source coverage and preventing empty runs.
- **Wikidata Priority Manufacturer Discovery (`src/services/catalog/adapters/wikidata.ts`)**:
  - Expanded `VALUES ?manufacturer` in `buildRecentPhonesQuery` to include Samsung Electronics (`wd:Q20718`), Apple, Google, OnePlus, Xiaomi, Motorola, vivo, OPPO, Honor, and Sony.
  - Bounded undated entities using a numeric QID threshold (`>= 130000000`) so newly added devices (e.g. Galaxy Z Fold 7 `Q135280843` and Galaxy S26+ `Q137793872`) lacking release dates are discovered without dragging in historic phones.
- **Wikipedia Search Variant Normalization (`src/services/catalog/adapters/wikipedia.ts`)**:
  - Added bidirectional `+` $\leftrightarrow$ `Plus` variant generation in `buildSearchVariants` (e.g. `Galaxy S26+` $\leftrightarrow$ `Galaxy S26 Plus`).
  - Added base family title fallback (`Galaxy S26` for `Galaxy S26 Plus`), updated `dedupeNonEmpty` to preserve symbolic search queries, and updated `pickBestTitle` to match family article prefixes even when brand names are present.
- **Samsung Devices Discovered, Enriched & Promoted**:
  - Enriched and promoted `Samsung Galaxy Z Fold 7`, `Samsung Galaxy Z Fold 8`, and `Samsung Galaxy S26+` into the active catalog, alongside `Samsung Galaxy Z Flip 7 FE`, `Galaxy A36 5G`, `Galaxy A56 5G`, and Galaxy M series models.
- **Spec Embeddings Backfilled**:
  - Executed `scripts/backfill-spec-embeddings.ts`: 19/19 phones embedded; 100% of all active catalog phones now have `spec_embedding IS NOT NULL`.
- **Scorecard Generation Verified & Completed**:
  - Added missing `markScorecardComplete` call in `scripts/scorecard-run.ts`.
  - Generated full 7-aspect scorecards for `apple-iphone-18-pro`, `apple-iphone-18-pro-max`, `samsung-galaxy-s26-ultra`, and `samsung-galaxy-s26`.
  - Documented Google AI Studio free-tier 20 RPD ceiling (`GenerateRequestsPerDayPerProjectPerModel-FreeTier`) as the root cause of daily scorecard delays.

### 2026-09-22 — Tiered pipeline priority, LLM thinking token budgeting, launch-day deterministic promotion

- **Tiered pipeline priority hierarchy established** — Enforced strict operational ordering:
  $$\text{Adding new phone of top company} > \text{Adding data of new phone} > \text{Updating data of old phone}$$
  In `src/services/ingest/scheduler/pick-phones.ts`, phones with `lastIngestAt === null` are sorted at the top of the queue and ordered by `brandPriorityRank` (Apple > Samsung > Nothing > Google), guaranteeing that newly discovered and promoted devices immediately receive review ingestion before older phones refresh.
- **Thinking token budget eliminated for structured extractions (`thinkingBudget: 0`)** — In `src/services/llm/gemini.ts`, `GeminiProvider.structured` now passes `providerOptions: { google: { thinkingConfig: { thinkingBudget: 0 } } }`. Eliminates 5,750+ reasoning tokens per call on `gemini-3-flash-preview`, dropping token consumption by 94%, preventing `finishReason: 'length'` JSON truncation, and reducing extraction latency from 30s to <1s.
- **Launch-day deterministic Wikipedia spec projection** — In `src/services/catalog/adapters/wikipedia.ts`, `projectPhoneSpec` now passes `{ allowEstimatedLaunchSpecs: true, brand }` so launch-day flagships with withheld battery mAh/RAM promote deterministically with zero LLM spend. Infobox prompt instructed to round decimals to 2 places and token cap increased to 8192.
- **Candidate lockout prevention on budget limits** — In `scripts/catalog-enrich-gsmarena.ts`, preview modes (`maxLlmCalls <= 0`) are guarded from updating candidates, and `markLlmBudgetExhausted` keeps priority brands in `status = 'discovered'` with `retryAfter = null` instead of applying a 24-hour lockout.
- **Automated scorecard cron deconfliction** — In `.github/workflows/scorecard-auto.yml`, shifted cron from 02:17 UTC to 04:17 UTC to eliminate concurrent quota contention with `ingest-tiered.yml`.
- **Active catalog expansion** — 5 new flagships enriched and promoted to active catalog: `apple-iphone-18-pro`, `apple-iphone-18-pro-max`, `apple-iphone-duo`, `samsung-galaxy-s26`, and `samsung-galaxy-s26-ultra`.

### 2026-09-26 — Flagship Scorecard Prioritization, Candidate Cleanup & Missing Images Pipeline

- **Intelligent Scorecard Prioritization & Frequency**:
  - Rewrote candidate selection ordering in `src/services/scorecard/scheduler.ts` (`pickScorecardPhones`) to prioritize unscored phones (`current_aspect_count < 7`), mainstream priority brands (Apple, Samsung, Google, OnePlus, Nothing, Xiaomi, Motorola), newest release dates, and phones that have never been scored (`last_scorecard_at IS NULL`).
  - Increased `.github/workflows/scorecard-auto.yml` cron frequency from once daily to every 6 hours (`17 4,10,16,22 * * *`). Fingerprint caching guarantees 0 LLM calls when chunks are unchanged.
  - Added immediate scorecard generation to `.github/workflows/ingest-on-new-phone.yml` following initial ingestion.
  - Computed full 7-aspect scorecards for `samsung-galaxy-s26-plus`, `samsung-galaxy-z-fold-7`, `samsung-galaxy-z-fold-8`, and `apple-iphone-16-plus`.
- **Database Catalog Candidate & Device Cleanup**:
  - Created and executed `scripts/cleanup-corrupt-candidates.ts` (wired into `pnpm catalog:cleanup`), purging 77 non-mainstream candidates (e.g. 8849, AGM, Doogee, Blackview, BLU, Acer) and carrier model number codes (`Samsung Corby II`, `A100`, `SGH-*`, `SCH-*`, `GT-*`, `W25`, `W26`, `Genoa`).
  - Purged obsolete legacy phone `samsung-galaxy-s5-neo` (2015 device) from the `phones` catalog table.
  - Hardened `src/services/catalog/candidate-policy.ts` with `LEGACY_MODEL_OR_FEATURE_PHONE_RE` and `isMainstreamCatalogCandidate` to reject carrier codes and require mainstream priority brands.
  - Restricted undated Wikidata entities in `src/services/catalog/adapters/wikidata.ts` to explicit smartphone classes (`wd:Q22645`, `wd:Q19723451`).
  - Enforced `isMainstreamPriorityBrand` filtering in `scripts/catalog-sync-mobileapi.ts`.
- **Studio Images Pipeline & 100% Backfill**:
  - Enhanced `src/services/catalog/studio-media-resolver.ts` with automated Wikidata / Wikimedia Commons fallback resolution.
  - Integrated `catalog-backfill-gsmarena-images.ts` into `.github/workflows/catalog-refresh.yml` and `scripts/catalog-auto.ts`.
  - Added dedicated scheduled workflow `.github/workflows/catalog-images.yml` running daily at 06:17 UTC.
  - Downloaded clean local studio renders for all 21 missing devices, achieving 100% (41/41) image coverage across active catalog devices.
