## 32. Continuous Source Expansion, Temporal Review Evolution & Bi-Directional Comparison System (Plan 29)

> **Normative reference:** Full architecture, data flow diagrams, and test specifications are in [Master Plan 29 (`docs/ImplementationPlans/29. continuous-source-expansion-and-temporal-review-evolution-plan.md`)](../ImplementationPlans/29.%20continuous-source-expansion-and-temporal-review-evolution-plan.md).

### 32.1 Root Cause: Unchanged Content Trap & Secondary Phone Orphan Bug

Consumer smartphone recommendations ($700 to $1,800 investments) require living, up-to-date consensus. Smartphone performance, battery health, and value propositions evolve dramatically over time:

1. **Launch Hype vs. Long-Term Reality**: Reviewers frequently reverse or temper opinions after living with a device for 3 to 12 months. Long-term reviews uncover critical realities: sustained battery drain after major OS updates, thermal throttling under continuous usage, display green-line issues, or camera shutter lag improvements.
2. **Generational & Competitive Value Shifts**: When a successor phone launches, the value proposition of the predecessor shifts immediately.
3. **The "Unchanged Content" Trap**: Prior ingestion runs repetitively queried `"brand model review"`, which search engines and YouTube resolved to top launch-day reviews. Because reviewers do not re-upload existing videos or edit existing articles, content hashes matched, triggering `unchanged-content` skips and freezing phones with only 3–5 launch sources.
4. **The "Secondary Phone Orphan" Bug**: In `orchestrator.ts`, checking `SELECT id FROM sources WHERE url = candidate.url` caused the pipeline to skip immediately whenever Phone B encountered a comparison video previously ingested under Phone A. Phone B received 0 chunks, its corpus fingerprint remained unchanged, and its scorecard was never calibrated with comparison insights.
5. **Context Poisoning**: Naively copying all chunks from comparison reviews into secondary phone corpuses poisoned older models with newer specs (e.g., attributing the iPhone 16 Pro's A18 chip and Camera Control button to the iPhone 15 Pro).

### 32.2 Multi-Platform Scout Architecture (`source-watch.ts`)

- **Feed list**: the creator and domain seeds (`scripts/seed/creator-profiles.ts`, `domain-profiles.ts`) are the
  source of truth. Every run writes them to `creator_profiles` and `domain_profiles`, so a merged change takes effect
  without a manual seeding step. A row disabled by hand stays disabled.
- **Channel identity**: each YouTube seed carries `feedAuthor`, the channel name its feed must show. Take ids from
  the channel's own page; never write one from memory.
- **Failures are reported** (`src/services/ingest/feeds.ts`): a non-200 answer, a page with no readable entry or
  another channel's name is a failure. The run exits 1 for a wrong channel, a channel unread for 72 hours, a
  publication feed that fails, or more than a quarter of feeds failing. `--dry-run` polls without writing.
- **0 LLM calls**: only public RSS/Atom feeds are read.
- **Storage budget**: working feeds mean more ingestion, so every ingest script first checks the database size
  against `DB_SIZE_BUDGET_MB` (`src/services/ingest/storage-budget.ts`) and stops, failing the workflow, when it is
  reached. `scripts/check-pipeline-health.ts` reports the size.
- **Hosts not collected**: GSMArena is disabled in the domain seed because its licence prohibits AI inference use.
- **New phones** (`src/services/catalog/feed-scout.ts`): a phone named in a video title and unknown to the catalog is
  staged without a launch date. Titles about leaks, rumours or renders are ignored.
- **Temporal Categorization**: Automatically categorizes candidate items based on title cues:
  - `launch`: First-look reviews, camera tests, launch unboxings.
  - `long_term_6m`: 3-month/6-month reviews, long-term daily driver follow-ups.
  - `long_term_1y`: 1-year reviews, revisited analyses, "still worth it in [year]".
  - `comparison`: Head-to-head showdowns, "vs", multi-phone battery drain tests.
  - `reliability`: Post-update battery drain tests, known defect reports.
- **Single-Query Batch Pre-Deduplication**: Resolves all candidates against `sources` and `crawl_queue` in a single SQL query (`inArray(crawlQueue.url, allUrls)`), inserting only genuinely novel candidates into `crawl_queue`.

### 32.3 Milestone-Gated Temporal Ingestion Engine

- **Database Gate**: Added `milestones_scouted: text[]` to `phones` table (migration 0019).
- **Engine**: Implemented `getDueMilestones()` and `recordScoutedMilestones()` in `src/services/ingest/scheduler/temporal-queries.ts`.
- **Milestone Thresholds**:
  - `launch`: Bootstraps launch-day queries.
  - `6m`: Triggers once when `ageDays >= 150` and `'6m'` is not in `milestones_scouted`.
  - `1y`: Triggers once when `ageDays >= 330` and `'1y'` is not in `milestones_scouted`.
  - `successor`: Triggers once when a newer model is cataloged.
- **Zero Search Waste**: Search queries execute exactly once upon threshold crossing, then record into `phones.milestones_scouted` and permanently close the gate. Ongoing discovery is handled by the 6-hourly RSS scout.

### 32.4 Entity-Constrained Chunk Association & Zero-I/O Fast Linking

- **Zero-I/O Fast Secondary Linking**: In `src/services/ingest/orchestrator.ts`, when a candidate URL matches an existing source in `sources`, the system checks `source_phone_links`. If unlinked:
  - Links the secondary phone in `source_phone_links` (`role='secondary'`).
  - Selectively indexes matching comparison chunks.
  - Invalidates the secondary phone's scorecard (`next_scorecard_at = now()`).
  - Executes in ~5ms local SQL transaction with **0 network calls and 0 LLM calls**.
- **Entity-Constrained Chunk Association**: In `src/services/ingest/writer.ts`, secondary comparison chunks are strictly filtered using `matchAliases(pc.text, secondaryAliases)`.
  - Only chunks that explicitly mention the secondary phone are copied.
  - Chunks are framed with `[COMPARISON EXCERPT: Comparing <primary> vs Secondary Reference]` and metadata `{ role: 'secondary', comparisonPrimarySubject: primarySlug }`.
  - Reuses precomputed 768-D vectors (zero token spend).

### 32.5 Temporal-Stratified Scorecard Calibration & Methodology Prompt

- **Temporal-Stratified RAG**: In `src/services/scorecard/agent.ts`, `stratifyPassages()` guarantees at least 2 retrospective/comparison passages (up to 3) in the 8-passage prompt context when available, preventing launch chunks from starving out newer evidence.
- **Passage Serialization**: Enriches `<passage>` tags with attributes: `published="YYYY-MM-DD"`, `stage="long_term_6m"`, `isComparison="true|false"`.
- **Frontier AI Lab Methodology Rules**:
  1. _Battery_: Long-term endurance tests and post-update drain reports strictly supersede launch-day unboxings.
  2. _Value_: Value is relative to current competition; comparison passages with newer rivals supersede initial MSRP.
  3. _Software_: Long-term update stability and bug fixes after 6+ months take precedence over launch firmware bugs.
  4. _Durability & Build_: Factors in long-term wear, scratches, or hinge issues noted in retrospective passages.

### 32.6 CI/CD Workflow Integration (`.github/workflows/source-watch.yml`)

- Runs on cron schedule `23 */6 * * *` (every 6 hours). A red run means a feed needs attention; the log names it.
- Concurrency group `source-watch` with `cancel-in-progress: false`.
- Feeds novel candidates directly into `crawl_queue`, consumed by the tiered ingestion runner (`scripts/ingest-auto.ts` / `.github/workflows/ingest-tiered.yml`).

### 32.7 Telemetry & Quality Gates

- **Telemetry Digest**: `scripts/ingest-report.ts` outputs distribution of sources by `temporal_category` and count of primary/secondary `source_phone_links`.
- **Test Suites**:
  - `src/services/ingest/scheduler/temporal-queries.test.ts` (7 tests, passed).
  - `src/services/scorecard/stratify.test.ts` (3 tests, passed).
  - `src/services/ingest/entity-constrained-chunks.test.ts` (2 tests, passed).
  - Full ingest test suites: 19 test files, 139 tests passed.
  - Full retrieval test suites: 6 test files, 36 tests passed.
  - Full scorecard test suites: 7 test files, 24 tests passed.
  - TypeScript typecheck (`pnpm typecheck`): 0 errors.
