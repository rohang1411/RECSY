# RECSY Change Log — 2026-Q2

> Append-only. Add new entries at the top of the file for the current quarter; never edit or reorder past entries.
> Entries moved verbatim from `RECSY_V2_PROJECT_CONTEXT.md` §22 (WP-51).

### 2026-06-26 - Ingest resume and catalog observability hardening

- **Root cause: resume jobs were failing without showing why no evidence was
  written.** A run could discover article candidates and have the Curator reject
  them all, but the per-phone summary only printed sources/chunks/errors. That
  made `sources=0 chunks=0 errors=0` look like the pipeline did nothing, even
  when rejection telemetry existed in `ingest_runs`.
- **Fixes** -
  - `AdapterRunSummary` and `ingest:auto` now surface `rejected` and `unusable`
    counts beside sources/chunks/errors, so empty runs distinguish "no usable
    source found", "curator rejected candidates", and real adapter errors.
  - The Curator default gate is relaxed from relevance/quality `0.50/0.40` to
    `0.45/0.30`, allowing focused but modest midrange-phone reviews to enter the
    corpus while still rejecting off-topic or very thin sources.
  - Scheduled `ingest-resume.yml` no longer passes `--fail-on-zero-success` or
    `--fail-on-empty`; resume keeps phones due for retry and records telemetry
    instead of failing a cron shard solely because external sources were empty.
  - `/internal/pipeline` now shows promoted canonical phones separately from the
    `catalog_candidates` queue (`pending`, `ready`, `blocked`), explaining why
    the visible catalog can show 20 phones while discovery has staged more rows.
- **Root cause: catalog promotion still waited for optional spec fields.**
  `PhoneSpecSchema` requires display size/resolution, chipset, RAM, storage, a
  battery capacity, and the charging object, but the catalog projection gate also
  blocked candidates missing `os` and `rear_cameras`. MobileAPI/OEM rows often
  have enough core specs for browse/recommendation but not camera/OS details, so
  they remained pending/quarantined unnecessarily.
- **Fixes** -
  - `findMissingCoreFields` now matches the runtime schema's true minimum:
    display size/resolution, chipset, RAM, storage, and battery capacity.
    Missing `os` and `rear_cameras` lower completeness/confidence but no longer
    block promotion.
  - `catalog:promote --ready` now revalidates staged/quarantined candidates that
    already contain structured `claims_json.promotion`, allowing older rows
    blocked by the previous gate to move forward without waiting for another
    external enrichment fetch.
  - Dry-run verification against the configured DB showed 8 of the first 10
    revalidated candidates would now promote; the remaining two still block on
    true missing/implausible required fields.

### 2026-05-26 - Catalog candidate approval root-cause fix

- **Root cause: staged phones were not moving to `phones` automatically** -
  investigation showed that candidates from the catalog refresh pipeline were
  being discovered, but the automatic approval/enrichment path was not
  consistently converting them into promotable records.
  - MobileAPI by-year rows often contain listing-level data, not full specs. The
    script logged those rows as quarantined, but persisted them as
    `discovered`/`pending_review`, making the approval queue look unresolved
    instead of accurately blocked by `missing_spec_field`.
  - `catalog:auto` ran Wikipedia/GSMArena enrichment before MobileAPI, so a
    later partial MobileAPI sync could overwrite enriched state with weaker
    pending/quarantined claims.
  - `catalog-enrich-gsmarena.ts` fetched runtime `PhoneSpec` objects from
    Wikipedia/GSMArena but wrote them directly into catalog promotion claims.
    Promotion expects the camelCase `CatalogPromotionClaimsSchema` projection
    input; the snake_case runtime spec looked like missing fields and blocked
    otherwise valid rows.
  - Wikidata duplicate bindings could select a contract manufacturer such as
    Foxconn/Hon Hai for an iPhone candidate, which hurt brand-priority ordering
    and downstream article/OEM matching.
- **Fixes** -
  - MobileAPI incomplete rows are now stored as `quarantined`/`quarantine` with
    issue codes, and a later partial MobileAPI sync no longer overwrites an
    existing `ready_to_promote` or `promoted` candidate with weaker claims.
  - `catalog:auto` now runs in the correct order: backfill, Wikidata discovery,
    optional MobileAPI, official OEM enrichment, optional Wikipedia/GSMArena
    enrichment, final `catalog:promote`, report. It also supports `--help` and
    `--dry-run`, and core command failures now fail the wrapper instead of
    producing a false successful completion.
  - `phoneSpecToCatalogProjectionInput` converts fetched `PhoneSpec` back into
    the catalog projection input shape before validation/promotion, with
    regression coverage.
  - `catalog-refresh.yml` now runs Wikipedia/GSMArena enrichment after OEM
    enrichment when `GEMINI_API_KEY` is configured, then runs a final
    `catalog-promote` pass.
  - Wikidata discovery now prefers consumer-facing OEM brands over contract
    manufacturers and stores normalized `officialUrl`/`launchDate` fields.
    `catalog:enrich-oem` scans duplicate Wikidata bindings for alternate
    official URLs, prefers cleaner canonical product URLs over localized
    variants, and the generic OEM page extractor prefers the staged consumer OEM
    brand over contract-manufacturer JSON-LD metadata.
- **LLM behavior** - discovery, MobileAPI sync, OEM enrichment, promotion, and
  import remain no-LLM paths. `catalog:enrich-gsmarena` can make LLM calls only
  after it finds a real Wikipedia infobox or GSMArena page; it does not write
  LLM output directly to `phones`, and the same strict `PhoneSpecSchema` gate is
  still required.
- **Operational meaning** - `pending_review` now means "needs another trusted
  data source or enrichment pass"; `quarantined` means "the system tried and
  found concrete validation blockers." A run with `promoted=0 quarantined=N`
  from MobileAPI is expected when the free endpoint returns partial listing
  rows rather than full spec sheets.

### 2026-05-18 - Automated catalog refresh foundation

- **Catalog schema foundation** - `drizzle/migrations/0005_breezy_pandemic.sql`
  adds catalog refresh metadata on `phones` plus `catalog_runs`,
  `catalog_source_profiles`, `catalog_snapshots`, `catalog_candidates`,
  `phone_identities`, `phone_configurations`, `catalog_source_claims`,
  `phone_media_assets`, and `catalog_quality_issues`. Finite catalog states use
  Postgres enums instead of free-text lifecycle fields.
- **No-LLM discovery path** - `pnpm catalog:refresh` with
  `--source wikidata --since-years 2` performs one Wikidata discovery query. It
  stores durable snapshots/candidates with global stable keys, records
  `llm_calls=0`, and keeps candidates as `pending_review`/`discovered` because
  Wikidata does not satisfy `PhoneSpecSchema` by itself. The adapter uses direct
  `P31` instance matches instead of a broad subclass path to avoid WDQS timeouts;
  `--dry-run` previews candidates without database writes.
- **Legacy identity backfill** - `pnpm catalog:backfill-identities` derives
  canonical keys for existing `phones`, seeds `phone_identities`, detects
  duplicate canonical keys, supports `--dry-run`, and performs no network or
  LLM calls.
- **Pure catalog modules** - identity normalization, snapshot hashing,
  `PhoneSpec` projection, validation, conservative alias generation, and the
  Wikidata/MobileAPI/OEM page adapters are covered by focused Vitest suites under
  `src/services/catalog`.
- **Promotion and structured-source path** - `pnpm catalog:import-specs --file
<path> --promote`, `pnpm catalog:sync-mobileapi --since-years 2 --promote`,
  and `pnpm catalog:promote --ready` make no LLM calls. Promotion validates
  `claims_json.promotion`, blocks incomplete specs, dedupes by
  slug/canonical-key/identities, and writes `phones`, identities, aliases,
  configurations, source claims, and remote-only media metadata. MobileAPI is
  optional and requires `MOBILEAPI_API_KEY`; without it, use Wikidata staging or
  `catalog:import-specs` from a structured export. MobileAPI free-plan limits
  are enforced in code: `catalog:sync-mobileapi` defaults to `--max-requests 50`,
  checks persisted month-to-date usage from `catalog_runs`, and uses
  `--min-request-gap-ms 12500`, staying at or below 50 requests/month and under
  5 requests/minute. MobileAPI candidate selection is mainstream-first within
  the fetched batch: complete Apple, Samsung, Xiaomi, vivo, OPPO,
  Transsion-family, and Nothing/CMF records are selected before niche brands.
  This is deterministic and makes no LLM calls or extra API calls.
- **MobileAPI implementation notes and fixes**:
  - Missing API key failure is intentional and now actionable: if
    `MOBILEAPI_API_KEY` is absent, `catalog:sync-mobileapi` exits with options
    to add the key, run Wikidata discovery, or import a trusted structured JSON
    export. The command explicitly reports `LLM calls: 0`.
  - Free-plan budget is enforced twice: a per-run cap (`--max-requests`,
    default 50) and cumulative month-to-date accounting from successful/failed
    `catalog_runs` with `stage in ('mobileapi_stage', 'mobileapi_promote')`. If
    the month is exhausted, the command skips before making a MobileAPI request;
    if partial quota remains, it reduces the run cap.
  - Rate pacing is enforced with `--min-request-gap-ms 12500`, keeping traffic
    under MobileAPI's 5 requests/minute free-plan limit. The seeded
    `mobileapi` catalog source profile also records `monthlyRequestBudget: 50`
    and `rateLimitMs: 12500`.
  - A dry-run SQL failure in the month-to-date usage query was fixed by avoiding
    a JSON expression on `checkpoint_json` and counting only MobileAPI stages.
    The schema guard now checks `catalog_runs.stage`, `request_count`, and
    `started_at` before the query.
  - A dry run that printed `blocked:missing_spec_field 8849 Tank X` was not an
    upstream API block. MobileAPI returned a device, but RECSY blocked promotion
    because that record did not satisfy the strict `PhoneSpecSchema`. Dry-run
    output now shows `scanned`, `selected`, `valid`, `blocked`,
    `mainstream_selected`, `incomplete_scanned`. Brand priority lives in
    `src/services/catalog/brand-priority.ts` and is covered by
    `brand-priority.test.ts`. Current ranks are Apple (1), Samsung (2),
    Nothing/CMF (3), OnePlus/OPPO/Realme (4), vivo/iQOO (5),
    Xiaomi/Redmi/POCO (6), Google/Pixel (7), Motorola/Moto (8),
    Transsion-family Tecno/Infinix/itel (9), Honor (10), and Sony/Xperia (11).
    This ordering is applied consistently across all catalog enrichment scripts.
  - `--limit` selection now scans the fetched batch, prefers complete/promotable
    records first, then applies brand priority, launch date, spec completeness,
    and stable name ordering. This prevents one incomplete niche phone from
    hiding valid mainstream phones already present in the same API response.
  - The MobileAPI adapter now uses description/hardware text as fallback spec
    evidence and parses RAM, storage, chipset, battery, charging, wireless
    charging absence, NFC absence, and common sub-brand names more carefully.
    RAM values such as `12GB RAM` are not misclassified as storage.
  - Candidate queue shaping lives in
    `src/services/catalog/candidate-policy.ts` and is covered by
    `candidate-policy.test.ts`. It exists because letting every source/script
    define ordering independently caused bad queue shape: unreleased phones,
    tablets, combined titles, and obscure brands could consume enrichment slots
    before released mainstream phones. The shared policy applies brand priority,
    newest released date, non-phone filtering, combined-title filtering, and
    future-date deferral in one place. This is the preferred fix because it
    removes duplicated heuristics, keeps discovery broad, and keeps promotion
    conservative.
- **OEM page enrichment path** - `pnpm catalog:enrich-oem --from-candidates
--promote --update-existing` fetches official manufacturer URLs already present
  on staged candidates, extracts JSON-LD/meta/visible spec text with
  `src/services/catalog/adapters/oem-page.ts`, validates the same strict
  `PhoneSpecSchema` projection, stages extracted records as `sourceKey:
  oem_page`, and promotes only complete T0 official records. It also supports
  `--url <official-product-url>` for one-off enrichment. When staged candidates
  do not already contain an official URL, the conservative no-LLM OEM resolver
  can derive official Apple, Samsung, Google, and Nothing URLs; resolver-derived
  pages are accepted only after brand/model verification. This path makes no
  LLM calls, defaults to a 2s delay between OEM page fetches, and is now wired
  into `.github/workflows/catalog-refresh.yml` after discovery/sync. If an OEM
  page does not expose enough CORE fields, the candidate remains pending for
  enrichment rather than polluting `phones`.
- **MobileAPI key setup** - Sign up at
  [mobileapi.dev/signup](https://mobileapi.dev/signup), confirm/sign in, copy
  the API key from the profile/dashboard page, add
  `MOBILEAPI_API_KEY=<key>` to `.env.local`, then verify with
  `pnpm catalog:sync-mobileapi --since-years 2 --limit 1 --dry-run`. Their docs
  show authenticated requests using `Authorization: Token YOUR_API_KEY` or
  `Authorization: Bearer YOUR_API_KEY`; RECSY uses the `Token` header form.
- **Scheduled workflow** - `.github/workflows/catalog-refresh.yml` now runs a
  lightweight open-source pass every Monday at 01:17 UTC and a full refresh on
  the first day of each month at 01:47 UTC. The weekly pass stages Wikidata and
  runs limited OEM enrichment without MobileAPI. The monthly pass includes
  MobileAPI when `MOBILEAPI_API_KEY` is configured. Scheduled runs continue with
  open sources when that optional secret is absent; manual runs still fail
  loudly when the requested `source` includes MobileAPI but the secret is
  missing. Spec embeddings are optional: the workflow exports all configured
  Gemini keys, runs the backfill only when `GEMINI_API_KEY` exists, and leaves
  quota-exhausted rows pending for the next run.
- **Operator report** - `pnpm catalog:report --days 30` summarizes run status,
  staged candidate state, request counts, and LLM call counts.
- **Automatic catalog refresh operating flow**:
  1. **Backfill legacy identities** - the workflow starts with
     `pnpm catalog:backfill-identities` so existing seeded rows have
     `canonical_key` and `phone_identities`. This prevents the refresh from
     creating duplicate rows for phones already in `phones`.
  2. **Discover candidates** - `pnpm catalog:refresh --source wikidata` finds
     recent phone-like entities and writes/updates `catalog_candidates` plus
     snapshots. These records are identity/discovery evidence only; they remain
     `discovered`/`pending_review` because Wikidata does not provide enough
     structured fields for `PhoneSpecSchema`. Discovery uses an upper
     release-date bound and post-filtering, so future/unreleased phones are not
     staged during normal refresh runs.
  3. **Fetch licensed structured candidates** - when configured,
     `pnpm catalog:sync-mobileapi --promote --update-existing` calls the
     MobileAPI by-year endpoint under the free-plan budget. MobileAPI rows are
     filtered for known future/upcoming launches, prioritized by complete specs
     first, then mainstream brand priority and newest released `launchDate`.
     Rows that satisfy `PhoneSpecSchema` become `ready_to_promote` and can be
     promoted immediately; incomplete rows are staged/quarantined with exact
     missing field codes. The by-year endpoint often behaves like a listing
     feed, so `promoted=0 quarantined=N` is expected when it returns partial
     specs.
  4. **Enrich from official OEM pages** - the OEM enrichment command scans
     staged candidates for official product URLs, including alternate URLs held
     in duplicate Wikidata bindings, and can resolve conservative official URL
     patterns for Apple, Samsung, Google, and Nothing when a candidate has no
     source URL. It applies the shared released-only brand-priority/newest-first
     policy, fetches selected pages politely, extracts JSON-LD/meta/visible spec
     text, and creates `oem_page` T0 promotion claims. This is the main path
     that turns discovery candidates into promotable catalog rows when official
     pages expose full specs. The
     normal automated command is
     `pnpm catalog:enrich-oem --from-candidates --promote --update-existing`;
     one-off official URLs can be processed with
     `pnpm catalog:enrich-oem --url <official-url> --promote --update-existing`.
  5. **Enrich from Wikipedia/GSMArena when Gemini is configured** -
     `pnpm catalog:enrich-gsmarena --limit N` processes remaining
     pending/quarantined candidates in shared mainstream brand priority, then
     newest `launchDate`/`releaseDate`, then pending state. It queries Wikipedia
     first, extracts a phone infobox when present, and calls Gemini only after a
     real candidate page/infobox is found. GSMArena remains a warm fallback
     because its search path is often protected by Cloudflare Turnstile. The
     returned runtime `PhoneSpec` is converted back into the catalog projection
     input shape before promotion, then validated by the same strict gate.
     Obvious non-phone devices such as iPads/tablets/watches are skipped, and
     candidates with no Wikipedia/GSMArena source are quarantined with
     `spec_source_not_found` plus a 30-day `retry_after` to avoid repeated
     dead-end lookups. Manual operators can pass `--retry-all` to reattempt
     those retry-window candidates after extractor/source improvements.
     Candidate queue shaping is centralized in
     `src/services/catalog/candidate-policy.ts`: discovery, MobileAPI sync, OEM
     enrichment, and Wikipedia/GSMArena enrichment all prioritize mainstream
     brands first and newest released phones second, while filtering obvious
     non-phones and combined multi-phone titles before they consume enrichment
     slots. Known future-dated devices are treated as unreleased, not as failed
     phones; they are filtered before staging when possible or deferred with
     `issueCodes=['unreleased_candidate']` and a `retry_after` just after launch.
     Wikidata rediscovery refreshes identity/snapshot fields without demoting
     quarantined, skipped, deferred, ready-to-promote, or promoted candidates
     back to `pending_review`. Plain `discovered`/`pending_review` rows can
     clear stale `retry_after` during rediscovery, so older backoff values do
     not hide candidates that still need enrichment.
  6. **Validate before write** - every potential promotion runs through
     `buildPromotionPlan`, `projectPhoneSpec`, plausibility checks, identity
     dedupe, and strict `PhoneSpecSchema`. Missing display, RAM, storage,
     cameras, battery, charging, weight, OS, Wi-Fi, Bluetooth, or NFC blocks
     promotion. The system prefers quarantine over corrupting `phones`.
  7. **Promote valid candidates** - valid candidates are written via
     `promoteCatalogCandidate`, which upserts/updates `phones`, identities,
     aliases, configurations, source claims, and remote-only media metadata.
     Different RAM/storage/color SKUs go into `phone_configurations`; they do
     not create separate canonical phones.
  8. **Downstream automation picks up new phones** - promoted active phones have
     `next_ingest_at = NULL`, so the existing tiered ingestion scheduler can
     ingest them immediately. Scorecards use the catalog-created grace window
     and normal ingest/scorecard scheduling so the recommender does not get a
     premature neutral scorecard before evidence exists.
  9. **Report and retry** - `pnpm catalog:report --days 30` shows created,
     updated, quarantined, request, and LLM counts. Quarantined candidates are
     not promoted automatically until another trusted source supplies the
     missing fields, an OEM extractor improves, or a reviewed structured import
     is supplied through `catalog:import-specs`.

### 2026-05-26 - Catalog refresh automation cadence fix

- **Root cause confirmed** - the workflow was scheduled only for the first day
  of each month, so a manual run one week ago was not expected to be followed by
  an automatic run until the next monthly cron. GitHub scheduled workflows run
  from the default branch, and `catalog-refresh.yml` exists on `master`, so the
  missing run was cadence/configuration rather than a branch visibility issue.
- **Weekly + monthly schedule** - `.github/workflows/catalog-refresh.yml` now
  runs a lightweight Monday 01:17 UTC pass (`source=wikidata`, low limits,
  `mobileapi_max_requests=0`) and a monthly 01:47 UTC full pass (`source=both`,
  MobileAPI capped at 50 requests). This keeps launch-week discovery moving
  while preserving the licensed API budget.
- **Secret-aware scheduled behavior** - scheduled runs skip MobileAPI with a
  GitHub Actions notice when `MOBILEAPI_API_KEY` is absent instead of failing
  the whole automation. Manual runs still fail when the requested source
  includes MobileAPI and the secret is missing, because that is an operator
  configuration error.
- **Gemini usage constrained** - catalog discovery, sync, promotion, and OEM
  enrichment remain no-LLM paths. The optional spec-embedding backfill exports
  all configured Gemini keys, runs only when the primary key exists, batches
  only `spec_embedding IS NULL` active phones, and now stops cleanly on quota
  exhaustion so remaining rows are retried on the next scheduled run.

### 2026-05-19 — Automated catalog pipeline hardening

- **Identity match scoped to `(source_key, external_id)`** — `findExistingPhoneMatches`
  in `promote.ts` previously queried `phone_identities` by `external_id` alone,
  allowing false-positive deduplication when two adapters happen to share a short
  numeric ID. The lookup now filters by both `source_key` and `external_id`, making
  cross-adapter collisions impossible.
- **`phoneUpdateValues` no longer resets `next_ingest_at`** — catalog metadata
  refreshes (`catalog:enrich-oem --update-existing`, `catalog:sync-mobileapi
--update-existing`) previously wiped `next_ingest_at` to `NULL` on every update,
  immediately re-qualifying a phone for ingest and burning daily quota. The field is
  now intentionally excluded from the update set.
- **Scorecard-on-data-available design confirmed** — new phones are promoted with
  `next_scorecard_at = NULL` (eligible immediately) but the scorecard scheduler's
  own `active_chunk_count > 0` guard prevents premature neutral rows. No artificial
  7-day delay is added. Aspect scores appear as soon as the first ingest run
  produces chunks (typically within 24–48h via the ingest → 24h nudge chain).
- **Spec-embedding backfill added to workflow** — `catalog-refresh.yml` now runs
  `backfill-spec-embeddings.ts` after the promotion step so promoted phones have
  their `spec_embedding` generated before the workflow exits and appear in semantic
  recommender results immediately.
- **OEM status filter fixed** — `catalog-enrich-oem.ts` previously queried a
  transient status for normal OEM retries. The OEM fetch path now selects
  concrete candidate states (`discovered`, `quarantined`, `failed`) and leaves
  `failed_transient` for deliberate deferrals such as known unreleased catalog
  candidates with a future `retry_after`.
- **`isLikelyOfficialPage` hardened** — added an explicit blocklist of known
  aggregator, review, and social-platform hostnames (GSMArena, PhoneArena, Reddit,
  YouTube, Amazon, etc.) so that Wikidata-sourced `officialWebsite` values pointing
  to non-OEM sites don't trigger unintended fetches.
- **`parseWeightG` regex hardened** — the OEM page adapter's weight parser
  previously matched any `{number}g` token, producing false values from "5G" or
  "128GB". The pattern now requires a value in the 80–399g range and uses a
  negative lookahead to exclude `b` (GB) and `hz` suffixes.
- **Wikidata discovery expanded to `P571 ∪ P577`** — the SPARQL query previously
  used only `P577` (publication date, primarily for books/media). Smartphones use
  `P571` (inception / hardware release date). The query now unions both properties
  so phones with only one property set are still discovered.
- **`updatedCount` double-counting fixed** — `catalog-sync-mobileapi.ts` was
  computing `updatedCount = updated + promoted`, conflating candidate upserts with
  phone promotions in the `catalog_runs` telemetry row. Now `updatedCount` tracks
  candidate upserts only; promotions are separately visible in the log output.

### 2026-05-19 — Wikipedia API spec enrichment + GSMArena Cloudflare discovery + brand priority overhaul

- **Root cause: GSMArena Cloudflare Turnstile block** — Investigation confirmed
  that GSMArena's search endpoint (`/res.php3?sSearch=...`) now serves a
  Cloudflare Turnstile CAPTCHA challenge to all headless HTTP clients, including
  our `PoliteHttp` adapter. The challenge page contains no device data, so the
  regex never matches and all 52 pending candidates logged "Not found" while the
  `llmCalls` counter was erroneously incremented (fixed: counter only increments
  when a real LLM call fires). GSMArena direct device pages may still be
  accessible if their numeric ID is known, but the search path — the only way to
  resolve brand+model to a page URL without a paid API — is blocked.
  `isBotChallengePage()` was added to `gsmarena.ts` to detect the Turnstile
  page early and return `null` immediately, avoiding wasted HTTP requests and
  falsely-counted LLM calls. The adapter remains in place as a warm standby for
  if/when access resumes.

- **Why Wikipedia API is the best free alternative:**
  - **Policy-compliant** — Wikipedia and the Wikimedia Foundation explicitly
    allow automated API access under the MediaWiki API terms. No ToS violation,
    no CAPTCHA, no ban risk.
  - **No paid account required** — Unlike MobileAPI (50/month limit), GSMArena
    (Cloudflare wall), or any scraping proxy, Wikipedia is completely free for
    this use case.
  - **Structured infobox data** — Phone articles on Wikipedia use a standardised
    `{{Infobox mobile phone}}` template with consistent field names (`ram`,
    `storage`, `battery`, `camera`, `screen`, `chipset`, etc.), making LLM-based
    extraction reliable and low-cost.
  - **Excellent coverage for priority brands** — Apple, Samsung, Nothing,
    OnePlus, vivo, Xiaomi, Google, and Motorola flagship phones all have detailed
    Wikipedia articles. Coverage is weakest for niche sub-brands (8849, Acer
    Sospiro, AGM) — precisely the brands that should be deprioritised.
  - **Complements Wikidata discovery** — RECSY already uses Wikidata's SPARQL
    endpoint for phone discovery. Wikipedia articles are a natural extension:
    same Wikimedia ecosystem, same open access policy, richer structured content.
  - **Graceful degradation** — If an article has no `{{Infobox mobile phone}}`
    block, the adapter returns `null` immediately without wasting an LLM call.
    If the article exists but has an infobox with too few fields, the adapter also
    skips (threshold: < 3 useful key-value pairs). MobileAPI is then tried as
    a fallback.
  - **Rate-limit-safe** — Wikipedia requests include a polite 1-second delay
    between calls and a descriptive `User-Agent`. Their threshold for bot banning
    is 200 requests/second — our pipeline runs at roughly 1/10 second.

- **Wikipedia API adapter** (`src/services/catalog/adapters/wikipedia.ts`) —
  Two-step fetch:
  1. `action=opensearch&search={brand}+{model}&limit=5` → find the article title
     with title similarity matching to avoid false positives.
  2. `action=parse&page={title}&prop=wikitext` → extract `{{Infobox mobile phone}}`
     block from the wikitext using a regex, then pass only the infobox to the
     LLM to minimize token spend.
     Exports:
  - `fetchWikipediaSpecs(brand, model): Promise<PhoneSpec | null>`
  - `checkWikipediaAvailability(): Promise<boolean>`

- **Enrichment script updated** (`scripts/catalog-enrich-gsmarena.ts`) —
  Renamed conceptually to the "enrichment script"; now tries Wikipedia first,
  then falls through to GSMArena if Wikipedia returns null. Both tiers share the
  same promotion/quarantine logic. The script also sorts all pending candidates
  by brand priority before processing, so Apple/Samsung/Nothing appear first.

- **Brand priority overhaul** (`src/services/catalog/brand-priority.ts`) —
  Revised order to match product strategy: **Apple (1) → Samsung (2) → Nothing (3)
  → OnePlus/OPPO/Realme (4) → vivo/iQOO (5) → Xiaomi/Redmi/POCO (6) →
  Google/Pixel (7) → Motorola (8) → Transsion (9) → Honor (10) → Sony (11)**.
  Priority sorting is now enforced in all three catalog enrichment scripts:
  `catalog-refresh.ts`, `catalog-enrich-gsmarena.ts`, and `catalog-sync-mobileapi.ts`.

- **Pipeline Observatory fixes** — Resolved 5 TypeScript errors introduced by
  the `PhoneSpecSchema` field relaxation (optional `rear_cameras`, optional `os`,
  optional `weight_g`): added `?.` optional chaining in `pipeline/page.tsx`,
  `compare/page.tsx`, `match.ts`, and `spec-embedding-text.ts`. Added
  `isBotChallengePage()` guard to `gsmarena.ts`. Fixed `catalog-auto.ts` env
  cast. All changes verified by `pnpm typecheck` passing with zero errors.

### 2026-05-18 - Recommender multi-turn clarification hardening

- **Clarify-turn memory bug fixed** - `getLatestRequirementsForSession` now
  loads the latest parseable `extracted_requirements` from any recommendation
  turn, including `intent: 'clarify'`. Previously it only considered
  `intent: 'recommend'`, so partial state captured during a clarification was
  written to the DB but ignored on the next turn.
- **Actionable-query clarify bypass** - `runRecommendationPipeline` promotes
  requirements to results when the merged state already has a budget plus a
  meaningful preference. Queries like "Suggest me a phone under $1200 with
  great camera" should rank immediately even if the LLM would prefer optional
  details such as Android vs iPhone.
- **Deterministic state merge** - new
  `src/services/recommender/requirements-merge.ts` extracts and preserves
  concrete facts (budget, aspect priorities, Android/iPhone, common
  must-haves, brand preferences, form factor, and "start over" resets) after
  the LLM structured extraction. This makes the LLM a language parser, not the
  sole source of memory.
- **Clarification loop cap** - after one prior clarify turn, the next turn is
  allowed to return broad results instead of asking another back-to-back
  question. This protects the core recommender flow from low-confidence model
  churn.
- **Ranking hardening** - Android/iPhone is treated as a hard platform filter,
  but platform words are removed from the soft must-have scoring multiplier so
  matching phones are not accidentally penalized for not repeating "Android" in
  their compact haystack.
- **Tests** - added regressions for under-extracted first turns, short platform
  follow-ups preserving prior budget/camera facts, explicit reset behavior,
  one-clarify cap behavior, and platform-filter scoring.

### 2026-05-15 — CI success gate, secrets-gate hardening, recommend state persistence, Gemini rotation

- **Required CI success gate** ([`59edc99`](https://github.com/rohang1411/RECSY/commit/59edc99)) — `ci.yml` gains a `required` job that acts as a single merge gate, aggregating all lanes (`quality`, `e2e`, `retrieval-eval`). Workflows now also run on `master` pushes so the gate fires on direct merges.
- **Secrets-gate for ingestion / scorecard workflows** ([`c4724d8`](https://github.com/rohang1411/RECSY/commit/c4724d8), [`18cdd6d`](https://github.com/rohang1411/RECSY/commit/18cdd6d)) — A reusable `secrets-gate` job checks for `GEMINI_API_KEY`, `DATABASE_URL`, and Supabase secrets before running the heavy jobs. On forks or environments without secrets, workflows skip cleanly instead of failing env validation or making unauthenticated LLM calls.
- **Recommend page state persisted in `sessionStorage`** ([`88dec02`](https://github.com/rohang1411/RECSY/commit/88dec02)) — `RecommendClient` now serializes the conversation history to `sessionStorage` on every update and hydrates from it on mount. A full browser refresh no longer wipes the pick cards and chat turns.
- **Multi-key Gemini rotation + client-side pacing** ([`902d8bb`](https://github.com/rohang1411/RECSY/commit/902d8bb)) — `GeminiProvider` cycles through `GEMINI_API_KEY`, `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, `GEMINI_API_KEY_4` on 429 / quota errors. `GeminiRequestGovernor` adds optional client-side token-bucket pacing (`GEMINI_RATE_LIMIT_PROFILE=google_ai_studio_free`) to spread requests within free-tier caps before hitting the server-side limit.
- **Scorecard chunk-id UUID validation regression fix** ([`3eee6f9`](https://github.com/rohang1411/RECSY/commit/3eee6f9)) — The scorecard extraction schema had lost its UUID format check on evidence `chunkId` fields. This allowed non-UUID strings to pass validation and produced silent evidence mismatches downstream. Restored strict `z.string().uuid()` validation.

### 2026-05-14 — Internal Pipeline Observatory dashboard

- **Initial dashboard** ([`d11c7ab`](https://github.com/rohang1411/RECSY/commit/d11c7ab)) — `/internal/pipeline` ships behind `INTERNAL_DASHBOARD_ENABLED`. Features: live DB stats (phone count, source count, chunk count, aspect coverage), corpus overview, metric cards.
- **Phone evidence + retrieval pipeline components** ([`c225079`](https://github.com/rohang1411/RECSY/commit/c225079)) — `PhoneEvidenceSection`, `RetrievalFunnel`, `RetrievalSection`, `RecommendSection`, `GuidedWalkthrough`, `EvidenceTimeline`, `ScoreBreakdown`, `ScorecardRadar`, `RequirementsViewer`, `ChunkViewer`, `SourceCard`, `DatabaseMap` — all backed by `src/services/internal/{pipeline-snapshot,phone-evidence,retrieval-explain,recommend-explain}.ts`. Full ADR: [0016](../../adr/0016-internal-pipeline-observatory.md).

### 2026-05-14 — Automated scorecard generation (ADR 0015)

- **Initial roll-out** ([`7082ee0`](https://github.com/rohang1411/RECSY/commit/7082ee0)) — `scripts/scorecard-auto.ts`, `src/services/scorecard/scheduler.ts`, `staleness.ts`; `phones.{last,next}_scorecard_at`; `scorecard_runs` telemetry table; `scorecard-auto.yml` cron (daily 02:17 UTC). Full ADR: [0015](../../adr/0015-automated-aspect-scorecard.md).
- **Telemetry + scheduling improvements** ([`a73a484`](https://github.com/rohang1411/RECSY/commit/a73a484)) — `markScorecardComplete` only fires when `updated > 0`; staleness skip writes seven `scorecard_runs` rows (one per aspect); GeminiProvider schema/API error differentiation; debug logging for validation errors ([`281be83`](https://github.com/rohang1411/RECSY/commit/281be83), [`be5df79`](https://github.com/rohang1411/RECSY/commit/be5df79)).

### 2026-05-15 — Tiered ingest cron + automated scorecard hardening

- **`.github/workflows/ingest-tiered.yml`** — Removed the `plan` job that selected tiers by day-of-week and matrixed `tier × shard`. Scheduled runs now use a **shard-only matrix** (`shard: [0..3]`) and pass **`--tier all`** so `pickPhones` can return **cold**-tier phones every day; `workflow_dispatch` still allows `--tier hot|warm|cold|all`. Fixes “cron runs but picks zero phones” when the catalog is mostly **cold** (>365d since launch) while the matrix only invoked `--tier hot` (or hot+warm) six days a week.
- **`scripts/scorecard-auto.ts`** — **`markScorecardComplete`** runs only when **`runScorecardForPhone` returns `updated > 0`**; if every aspect fails, the phone stays due, a **warn** is logged, and **`failures`** increments for exit-code semantics. Staleness path (`chunks_unchanged`) inserts **seven** `scorecard_runs` rows (one per `ASPECT_NAMES`) instead of a single `aspect: 'camera'` sentinel.
- **Documentation** — [`docs/ImplementationPlans/automated-scorecard-generation.md`](../../ImplementationPlans/automated-scorecard-generation.md) updated (status, verification plan, mitigations). **[§12](../12-aspect-scorecard.md#12-aspect-scorecard-agent)** now documents automated scorecard **frequency**, **batch limit**, **due-phone selection**, **+3 / +7 d** rescheduling, **staleness fingerprint**, and **ingest 24 h nudge** in full.

### 2026-05-15 — Ingestion resumability, audit telemetry, and operator tooling

- **Schema** (`drizzle/migrations/0004_equal_sauron.sql`) — `ingest_runs`: `stage`, `error_code`, `retry_after`, `candidate_title`; `phones.last_ingest_status`; indexes for resume queries.
- **Orchestrator** — Hash pre-check before curator/embed; `recordFailedRun` for curator, embed, disambiguator, and fetch failures with classified `error_code`.
- **Scheduler** — `pickResumePhones`, `pickPhonesEmptyCorpus`, `getFailedCandidatesForPhone`; legacy quota errors matched via `error` text when `error_code` is null.
- **CLI** — `pnpm ingest:auto --resume-failed`, `--resume-window-days`; `ingest:report` sections for quota failures and `last_ingest_status`.
- **CI** — [`.github/workflows/ingest-resume.yml`](../../../.github/workflows/ingest-resume.yml) at 03:20 UTC.
- **DX** — `pnpm db:migrate` / `db:generate` / `db:studio` load `.env.local` for `DATABASE_URL`.
- **Documentation** — [`ingestion-resumability-and-intelligent-retry.md`](../../ImplementationPlans/ingestion-resumability-and-intelligent-retry.md) (implemented); **[§13](../13-ingestion-pipeline.md#13-ingestion-pipeline-mcp-style-adapters)** audit trail + **[§16](../../CURRENT_STATE.md#16-observability-ops--security)** log locations.

### 2026-05-13 - YouTube transcript fallback chain hardening

- **External transcript fallbacks.** YouTube ingestion now tries two optional
  subtitle-only fallbacks after the in-process `youtubei.js` / `timedtext`
  paths fail: `yt-dlp` and Python `youtube-transcript-api`. Both normalize
  their outputs into the existing timestamped `TranscriptSegment[]` path.
- **Ban-risk controls.** The fallback layer does not download audio/video,
  uses short timeouts and one retry max, spaces external attempts, and does not
  use account cookies unless an operator explicitly configures
  `YTDLP_COOKIES_FILE` / `YTDLP_COOKIES_BASE64`.
- **GitHub Actions support.** Manual, tiered, and new-phone ingestion jobs now
  install Python 3.12 plus `yt-dlp` and `youtube-transcript-api`. Optional
  secrets (`YTDLP_COOKIES_BASE64`, `YTDLP_PROXY`, `YTDLP_EXTRACTOR_ARGS`) can
  be supplied without changing code.

### 2026-05-06 - YouTube ingestion unusable-source telemetry

- **YouTube transcript misses are no longer hard adapter errors.** Public
  YouTube discovery can find good candidate review videos while all transcript
  paths return empty/400 because captions are unavailable to the current
  client/IP. The orchestrator now records those `NotFoundError` fetch failures
  as `skippedUnusable` instead of `errors`, so a phone run that successfully
  ingests articles is not failed by transcript-only misses.
- **CLI summary now separates `unusable` from `errors`.** `pnpm ingest` prints
  per-adapter and total unusable counts, making `discovered > 0, fetched = 0`
  diagnosable without reading debug logs.
- **`youtubei.js` parser noise suppressed.** The adapter turns the library's
  internal logger off before creating the Innertube client; actionable failures
  still flow through the app's structured `pino` logs.
- **Regression coverage.** Added `orchestrator.test.ts` cases proving
  `NotFoundError` is counted as unusable while unexpected failures remain
  errors.

### 2026-04-22 — Automated, tiered ingestion with LLM curation (ADR 0014)

- **ADR 0014** — [automated tiered ingestion with LLM curation](../../adr/0014-automated-ingestion-curation.md). Extends ADR 0003 (TypeScript ingestion) with a scheduling + curation layer so the corpus refreshes without operator involvement.
- **Freshness tiers** (`src/services/ingest/scheduler/tiers.ts`) — `classifyTier(launchDate)` → `hot` (≤60d, ~3.5d cadence) | `warm` (60–365d, 7d) | `cold` (>365d, 14d). `computeNextIngestAt(tier)` returns the next refresh timestamp. Single source of truth for the scheduler, cron, and UI.
- **Scheduler** (`src/services/ingest/scheduler/{pick-phones,enqueue}.ts`) — `pickPhones({ tiers, shard, totalShards, limit })` picks phones where `next_ingest_at <= now()` (or null = immediately due), filters by tier, shards deterministically via FNV-32 on phone id, orders hot → warm → cold. `markIngested` writes `last_ingest_at=now` + `next_ingest_at=now + interval(tier)`; `bootstrapNextIngestAt` jitters a fresh cohort across the first interval.
- **CuratorAgent** (`src/services/ingest/agents/curator.ts`) — Gemini Flash gatekeeper between `chunk()` and `embed()`. Scores `relevance`/`quality` (0–10), extracts `aspectsCovered`, emits `sentimentSummary`. Dropped sources skip embedding; `rejectedReason` lands in `ingest_runs`. Permissive fallback on LLM error (keep un-enriched) — we'd rather have raw content than lose it.
- **DisambiguatorAgent** (`src/services/ingest/agents/disambiguator.ts`) — only invoked when heuristic alias matching finds ≥2 distinct phones in the title+description. Picks a primary (confidence + reason) and secondaries (relevance). Orchestrator reassigns the primary phone via `phoneLookup(slug)` when the LLM's pick differs from the ingesting phone, and writes `source_phone_links` rows with `role='primary' | 'secondary'`.
- **Alias matcher** (`src/services/ingest/agents/alias-match.ts`) — longest-match-wins so "Galaxy S25 Ultra" suppresses "S25" for the same span. Aliases are cached once per orchestrator run.
- **Polite HTTP** (`src/services/ingest/http.ts` + `rate-limit.ts`) — per-host token-bucket persisted in `rate_limit_state` so parallel GH Actions shards cooperate via UPSERT; UA pool of 3 self-identifying variants; robots.txt cache (24h in `domain_profiles` + in-memory); `Retry-After` honoring on 429/503 capped at 30s; timeout + `p-retry` exp backoff with jitter. Default limits: gsmarena 4s, reddit 2s, youtube 1s, everything else 3s.
- **New adapters:**
  - `GsmArenaAdapter` — discovery via `phones.raw_json.gsmarenaUrl` override + `res.php3?sSearch=<brand> <model>` → device page → in-site `*-review-*.php` links. Fetch reuses Readability through `http.ts`.
  - `YouTubeChannelAdapter` — RSS-based discovery from `creator_profiles` allowlist (MKBHD, Mrwhosetheboss, TheTechChap, SuperSaf, TheUnlockr, MrMobile). Matches entries against `phone_aliases` and only emits candidates where the target phone is mentioned. Reuses `YouTubeAdapter.fetch/chunk` for transcripts. Per-run RSS cache.
- **Reddit extension** (`src/services/ingest/adapters/reddit.ts`) — subreddit allowlist now DB-driven from `subreddit_profiles` with a hardcoded fallback for tests. Discovery adds `/r/<sub>/new.json` polling alongside `/search.json` — enabled for `scope='device'` subs and for general-scope subs when the phone is fresh.
- **Schema additions** (`src/services/db/schema.ts`):
  - `phones.lastIngestAt`, `phones.nextIngestAt`, `phones.ingestTier`.
  - New tables: `phone_aliases`, `creator_profiles`, `subreddit_profiles`, `domain_profiles`, `source_phone_links`, `crawl_queue`, `rate_limit_state`.
  - `sources` gains `relevance`, `quality`, `aspects_covered`, `sentiment_summary`, `view_count`, `engagement_score`, `published_precision`.
  - `ingest_runs` gains `tier`, `discovery_strategy`, `rejected_reason`.
  - `source_type` enum extended with `'gsmarena'`.
  - Seed scripts for the four profile tables (`scripts/seed/{phone-aliases,creator-profiles,subreddit-profiles,domain-profiles}.ts`).
- **Scripts + workflows:**
  - `scripts/ingest-auto.ts` (`pnpm ingest:auto`) — tiered CLI: `--tier hot|warm|cold|all --shard K --total-shards N --limit N --per-phone-limit N --dry-run`. Wires the full agent stack, updates `next_ingest_at` via `markIngested` on success.
  - `scripts/creator-watch.ts` (`pnpm creator:watch`) — RSS-only poll. Enqueues hot-tier rows into `crawl_queue` with alias-matched URLs. No embedding. Cheap enough for 4×/day.
  - `scripts/ingest-report.ts` (`pnpm ingest:report [--days N]`) — weekly audit: runs by adapter×status, by tier, top `rejected_reason`, avg relevance/quality on new sources, phones overdue relative to 2× their tier's interval.
  - `.github/workflows/ingest.yml` — retired the hand-coded nightly roster; now only a manual `workflow_dispatch` entrypoint.
  - `.github/workflows/ingest-tiered.yml` — daily 02:17 UTC, four-shard matrix calling `ingest-auto.ts` (**as of 2026-05-14**: `schedule` uses `--tier all`; earlier revision used a `plan` job + day-of-week tier matrix, which skipped cold-tier phones on non-Sundays). `max-parallel: 4`.
  - `.github/workflows/creator-watch.yml` — every 6h, 23 minutes past the hour.
  - `.github/workflows/ingest-on-new-phone.yml` — `workflow_dispatch` bootstrap for admin-added phones.
- **Empty-corpus UX, time-aware** (`src/services/chat/answer.ts`) — `buildNoContextMessage(phoneMeta)` names brand + model, mentions days-since-last-ingest, and surfaces the next scheduled refresh window (e.g. "Next refresh is scheduled in about 12h"). `POST /api/ask` passes `{brand, model, lastIngestAt, nextIngestAt}` from the same row it already fetches. No more developer-oriented `pnpm ingest --phone <slug>` in user-facing text. ADR 0012's short-circuit + `NO_CONTEXT_MODEL='no-context@v1'` sentinel stay.
- **Verification**: 112/112 tests green across `src/services/chat` + `src/services/ingest` (15 test files). Linter clean. New unit tests: `alias-match.test.ts`, `disambiguator.test.ts`, `gsmarena.test.ts`, `youtube-channel.test.ts`, `reddit.test.ts` (extensions), `tiers.test.ts`, `pick-phones.test.ts` (`shardIndex`), plus `buildNoContextMessage` cases on `answer.test.ts`.

### 2026-04-22 — Context-aware recommender summaries, tie honesty, client settings (ADR 0013)

- **ADR 0013** — [context-aware recommender summaries, tie/no-data honesty, and a client settings surface](../../adr/0013-recommender-summary-context-tie-honesty-settings.md).
- **`src/services/recommender/match.ts`** — `rankCandidates` now returns a richer `RankResult` with `scoresTied`, `scorecardMissing`, and normalised `weights`. New helpers `hasRealAspectData`, `aspectsByWeight`, and `SCORE_TIE_EPSILON`. `pickSummaryLine(entry, context)` takes a `SummaryContext { weights, refined, corpusScorecardMissing }` and emits one of four explicit strings: refined + data (primary and secondary aspects), refined + no data, fresh + no data, fresh + data (existing behavior).
- **`src/services/recommender/run-recommendation.ts`** — threads `refined` into `rankCandidates`, computes `topAspects` from the normalised weights, and surfaces the new flags on `RecommendPipelineResult.results`.
- **`POST /api/recommend`** — response gains `scoresTied: boolean`, `scorecardMissing: boolean`, `topAspects: string[]` alongside `refined`.
- **`/recommend`** — picks header appends the top ranking aspects (`· by camera then performance`); a new `role="note"` banner between the header and the pick list names ties and no-data states; an honest chat bubble is appended to the conversation when ranking could not separate picks.
- **`src/lib/client-settings.ts`** — new `useClientSetting<T>(key, fallback)` hook backed by `localStorage` via `useSyncExternalStore`, with a module-level emitter for same-tab sync and a `storage` listener for cross-tab sync. `CLIENT_SETTING_KEYS` + `CLIENT_SETTING_DEFAULTS` are the canonical registry.
- **`/settings`** — new route with an accessible toggle (`role="switch"`, `aria-checked`) for “Enter key sends message.” Header nav gains a Settings link.
- **`/recommend` + `/p/[slug]`** — both chat inputs now read the `enterToSend` setting and gate their Enter-submit handler on it. Shift+Enter always inserts a newline; disabling the setting makes Enter insert a newline as well.
- **Tests** — `src/services/recommender/match-summary.test.ts` covers `hasRealAspectData`, `aspectsByWeight`, the four `pickSummaryLine` branches, and `rankCandidates` tie/missing-scorecard flag propagation.
- **Issues log** — §23 adds entries for “three identical 5.00 scores, same ‘camera’ line on refine” and “no user control over Enter-to-send.”

### 2026-04-24 — Recommender refine path, rank UI, empty-corpus honesty (ADR 0012)

- **ADR 0012** — [recommender refine, rank UI, empty-corpus](../../adr/0012-recommender-refine-rank-ui-and-empty-corpus-honesty.md).
- **`src/services/recommender/refine-intent.ts`** — new heuristic `detectRefineIntent(message)` with positive refine patterns and new-query hints; conservative by design.
- **`src/services/recommender/session.ts`** — new `getLatestRecommendPickIds` helper (reads `candidatePhoneIds` from the most recent `recommend` turn).
- **`src/services/recommender/run-recommendation.ts`** — when refine is detected and prior picks exist, narrows the catalog to those ids before ranking; sets `refined: true` on the result; falls back to full catalog if filters exclude all prior picks.
- **`POST /api/recommend`** — response now carries `refined: boolean`.
- **`/recommend`** — explicit `Top pick / Runner-up / 3rd` rank badges on every card; list header states the count honestly (“Showing 2 picks, ranked”); “Re-ranked your earlier picks” label appears when the server signals a refine.
- **`src/services/chat/answer.ts`** — empty-corpus short-circuit: if hybrid retrieval returns zero chunks, `runPhoneQna` returns a deterministic message (routed to Recommend / Compare) **without calling the LLM**, `model: 'no-context@v1'`, `tokensIn/tokensOut: 0`. Fixes the “every answer says there is no info” behavior on phones with no ingested sources.
- **`src/app/p/[slug]/phone-chat.tsx`** — forwards `retrievalTrace` from the NDJSON `done` event into React state; the “Show retrieval pipeline & sources” disclosure now actually renders (was dropped on the client despite the server sending it).
- **Tests** — `refine-intent.test.ts` (positive + negative + long-message + new-query-hint) and `answer.test.ts` (zero-chunk short-circuit asserts no LLM call + sentinel model).
- **Issues log** — §23 adds entries for “follow-ups feel repetitive,” “phone ask reports no info for everything,” and “retrieval trace button missing.”

### 2026-04-22 — Compare: direct `/compare` + invalid slugs

- **`/compare`** — GET form to enter two slugs (no empty “dead end” on direct
  navigation); invalid slugs show a clear message + form instead of `notFound()`.

### 2026-04-21 — Phone UX, About, Compare, images & price (ADR 0009)

- **ADR 0009** — [phone page detail, about, compare, recommender price](../../adr/0009-phone-ux-images-compare.md).
- **`/p/[slug]`** — `PhoneSpecSummary`, header shows `msrp` + `PhoneImage` (placeholder if no `image_url`).
- **`/about`**, **`/compare?a&b=…`** — static about; server compare table + 404 when a slug is missing.
- **API** — `RecommendApiPick` + `ScoredCandidate` include `msrpUsd`, `imageUrl` (`src/services/recommender/catalog.ts` loads `image_url`).
- **UI** — Browse + recommend cards use `PhoneImage`; recommender “Compare the top 2” deep-link; nav shows Browse / About / Compare on mobile.
- **`docs/compare/README.md`** — operator one-pager.

### 2026-04-21 — Recommender: Gemini `responseSchema` + retry fix

- **Form factor** — Llm Zod no longer uses a 2-tuple for screen size
  (Gemini/JSON “items” / protobuf limitation); use
  `screen_size_min_in` / `screen_size_max_in` → `normalize` →
  `screen_size_range_in` for `match.ts`. Legacy tuple / DB JSON still round-trip
  via preprocess.
- **Retry** — second structured attempt appends a **`user`** nudge, not
  `system` (Gemini: system only at the start of the conversation).
- **Docs** — `docs/recommender/README.md`, ADR 0007 supplement, §11 comment.

### 2026-04-21 — Recommender: Stage A Zod hardening (structured extraction)

- **`userRequirementsSchema`** — tolerate typical Gemini/JSON output (lowercase
  aspect names after trim, 0–100 relative weights, currency-shaped `min`/`max`,
  `null` for optional nested objects, coerced `confidence`) before
  `normalizeUserRequirements`; `requirements-schema.test.ts` locks examples.
- **`docs/recommender/README.md`** — documents `LLM_SCHEMA_VIOLATION` (double
  validation failure) and the lenient-parse pattern.
- **§11** in this file — “runtime `UserRequirements`” vs Zod+LLM input clarified.

### 2026-04-21 — Phase 6 MVP (browse + faceted filters)

- **ADR 0008** — [browse filters: URL contract, server SQL, logging note](../../adr/0008-browse-filters-mvp.md).
- **`src/features/browse/`** — `search-params` + `query` (`browseWhereFromState`).
- **`src/app/browse/`** — `GET` filter form, list + count, distinct brands.
- **Tests** — `search-params.test.ts` (parse + query string round-trip).
- **`docs/browse/README.md`** — operator map; **§20** risk register row for
  untrusted URL params marked mitigated; §6 and §19 updated.

### 2026-04-21 — Recommender: `spec_embedding` backfill + semantic bump

- **`pnpm spec-embed:backfill`** — `scripts/backfill-spec-embeddings.ts`; fills
  `phones.spec_embedding` from `buildSpecDocumentForEmbedding` + Gemini
  embeddings (default: null columns only; `--force` re-embeds active phones).
- **`src/services/recommender/spec-embedding-text.ts`**, **`vector-utils.ts`** —
  query/spec text for aligned cosine, `parseVectorColumn` + cosine helper.
- **`match.ts`** — `specSemanticBonus`, `rankCandidates(..., { queryEmbedding })`;
  catalogue loads `spec_embedding`.
- **Tests** — `extract-requirements.test.ts` (mock `LlmProvider`), plus unit
  tests for vector + spec text.
- **[ADR 0007](../../adr/0007-recommender-mvp.md)** + **§20 risk register** updated
  (mitigated row for spec vectors; entries kept when status changes).

### 2026-04-21 — Phase 5 MVP (conversational recommender)

- **`src/services/recommender/`** — `UserRequirements` Zod schema + merge
  normalisation, Flash structured extract, phone catalog + aspect join,
  filters, weighted score, diversity, relaxation ladder.
- **`POST /api/recommend`** — session cookie, `recommendation_turns` persistence,
  `consumeRecommendRateLimit`, clarify vs results response shape.
- **`/recommend`** + **`/browse`** — user-facing intake and active-phone list.
- **[ADR 0007](../../adr/0007-recommender-mvp.md)** — MVP vs §11 full vision.
- **`docs/recommender/README.md`** — operator / developer map.

### 2026-04-21 — Phase 4 MVP (aspect scorecard)

- **`src/services/scorecard/`** — combined-query retrieval per aspect, Zod
  extraction schema, chunk-id validation with one retry + strip, recency
  confidence bump, upsert into `aspects`.
- **`pnpm scorecard:auto`** — automated daily pipeline (`scripts/scorecard-auto.ts`).
- **`pnpm scorecard:run`** — manual CLI `scripts/scorecard-run.ts`; `--phone <slug>` or
  `--all` (active phones only).
- **`ScorecardSection`** on `/p/[slug]` — renders when at least one aspect row
  exists; seven-axis list with score, confidence, evidence counts, summary.
- **[ADR 0006](../../adr/0006-aspect-scorecard-mvp.md)** — MVP scope, deferred
  calibration / multi-query / cron.
- **`docs/scorecard/README.md`** — operator guide.

### 2026-04-24 — Phone Q&A scope, product images, landing IA, ask retrieval trace

- **[ADR 0011](../../adr/0011-phone-qa-scope-images-home-ask-trace.md)** — Chat `SYSTEM_PREAMBLE`
  (single-phone scope, redirect cross-catalog questions); `phone-chat` help copy; `PhoneImage`
  `<img>` + `referrerPolicy="no-referrer"`; home page “What you can do” cards;
  `buildAskRetrievalTrace` + `retrievalTrace` on NDJSON `done`; collapsible UI.
- **Docs** — this file (feature table + backlog), `docs/RECSY_V2_PROJECT_GUIDE.md` §4/§6/§9/§13/§16,
  `docs/retrieval/README.md` §9.

### 2026-04-21 — Phase 3 MVP (phone Q&A + rate limit + smoke)

- **`POST /api/ask`** — Zod body, IP-hashed rate limit, hybrid retrieval,
  citation validation + single retry, NDJSON response, `chat_queries` log.
- **`/p/[slug]`** — `PhoneHeader` + ask UI with inline citation chips.
- **`pnpm retrieval:smoke`** — live DB hybrid retrieval sanity check.
- **`rate_limits` unique index** — enables atomic upserts (see Issues Log).
- **`getPostgres()`** — exposes the raw `postgres` driver for retrieval SQL.

### 2026-04-21 — Phase 3+ (Playwright, eval tiers, optional LLM rerank)

- **[ADR 0005](../../adr/0005-e2e-and-evaluation.md)** — CI E2E strategy, evaluation
  tiers, rerank fail-open semantics.
- **`pnpm e2e` / `playwright.config.ts`** — SSR phone page + mocked `/api/ask`
  NDJSON; CI job uses `pgvector/pgvector` + `db-setup`.
- **`docs/eval/README.md` + `pnpm eval:retrieval`** — fixture-driven hybrid
  retrieval checks (local / staging; embedding cost).
- **`RETRIEVAL_LLM_RERANK`** env + `src/services/retrieval/llm-rerank.ts` —
  structured Flash rerank after MMR; telemetry on `RetrievalDebug.llmRerank`.
- **`drizzle/extensions.sql`** — `CREATE SCHEMA IF NOT EXISTS extensions` for
  portable extension installs.

### 2026-04-21 — Phase 3 in progress (retrieval layer landed)

- **ADR 0004** written:
  [`docs/adr/0004-hybrid-retrieval.md`](../../adr/0004-hybrid-retrieval.md).
  Locks in the vector + FTS + RRF + MMR + source-coverage composition,
  parameter defaults (`kPerRetriever=30`, `rrfK=60`, `mmrLambda=0.6`,
  `minDistinctSources=3`, `targetResults=8`), the citation-tag
  contract for the chat layer, and the explicit things we're NOT
  doing yet (no HyDE, no cross-encoder, no external vector DB, LLM
  rerank behind a flag).
- **FTS scaffolding** migrated live: `drizzle/fts.sql` adds a
  `chunks.text_tsv` generated column (`to_tsvector('english', text)`,
  `STORED`), a GIN index on it, and a `gin_trgm_ops` GIN index on
  `chunks.text` for similarity fallback. The `db:setup` orchestrator
  picked up a new step 3/5; `db:smoke` now asserts 7/7 checks
  including the generated column + both indexes.
- **`src/services/retrieval/`** full module landed and wired through
  the barrel:
  - `types.ts` — public contracts (`RetrievedChunk`, `Retriever`,
    `RetrievalOptions`, `RetrievalResult`, telemetry shape).
  - `vector.ts` — `VectorSearch` retriever: cosine via pgvector HNSW,
    joined with `sources`, optional embedding passthrough for MMR.
    Includes a pedantic `toVectorLiteral` helper so the `postgres`
    driver can't mangle `number[]` into `text[]`.
  - `fts.ts` — `FtsSearch` retriever: tsvector match via
    `websearch_to_tsquery` with a trigram similarity fallback when
    tsvector returns zero matches. Query sanitisation strips control
    characters and clamps to 2 KB.
  - `rrf.ts` + `rrf.test.ts` — pure Reciprocal Rank Fusion, 8 unit
    tests covering empty input, tie-breaking stability,
    contribution tracking, input immutability, and k behaviour.
  - `mmr.ts` + `mmr.test.ts` — pure MMR rerank + cosine similarity,
    12 unit tests including identity at λ=1, diversity at λ=0,
    missing-embedding penalty path, and the `cosineSimilarity` edge
    cases (antipodal, zero, dimension mismatch).
  - `coverage.ts` + `coverage.test.ts` — source-coverage clamp with
    a displace-and-promote second pass. Bug caught by tests: the
    default `maxPerSource` uses `ceil(k / minDistinctSources)`, not
    `floor`, so `k=4 min=3` yields `max=2` and actually fills all 4
    slots.
  - `retriever.ts` — `HybridRetriever` orchestrator: embeds the query
    once via `LlmProvider.embed`, runs vector + FTS in parallel
    (with per-retriever error containment), fuses with RRF, reranks
    via MMR, clamps via coverage. Emits rich per-stage telemetry
    (`vector.ms`, `fts.ms`, `rrf.ms`, `mmr.ms`, `coverage.relaxed`,
    `totalMs`) at info + debug levels.
- **`docs/retrieval/README.md`** written — operator/developer guide
  with a call-site example, tuning knobs table, observability guide,
  and a debugging playbook ("answer cites the wrong chunk", "MMR
  dropped chunks I wanted", "I get `relaxed: true` everywhere").
- **Issues Log (§23) introduced** as a permanent section, ordered by
  severity, cataloguing every non-trivial issue we've hit so far
  (Phase 0 through 2) plus the known external limitations that
  aren't bugs. Maintain going forward: every non-trivial breakage
  gets a severity-sorted entry with symptom, root cause, fix, and
  hardening notes.
- **Doc hygiene**: purged the last remaining stale references to the
  old Python ingestion plan and `text-embedding-004` from §6, §7,
  §8, §13, §14 (and the system-architecture diagram). The project
  context now matches reality everywhere.
- **Verification**: `pnpm typecheck` clean; `pnpm test` 69/69 green
  (7 test files); `pnpm lint` clean; `pnpm db:smoke` 7/7 green.

### 2026-04-21 — Phase 2 shipped (ingestion closed out)

- **Live end-to-end verified**: `pnpm ingest:smoke` drives a complete
  article-adapter round-trip against a real Wikipedia article, then
  reruns to assert idempotency. **10/10 checks green** — 1 source,
  23 chunks, 768-dim embeddings, contiguous indices, skipped re-run,
  advanced `last_fetched_at`, telemetry rows.
- **Embedding model migrated** to `gemini-embedding-001` (Gemini
  retired `text-embedding-004` on the v1beta endpoint). Dimension
  locked to 768 via a hardcoded constant in
  `src/services/llm/gemini.ts` (matches the `vector(768)` column),
  `taskType: 'RETRIEVAL_DOCUMENT'` for better retrieval recall.
  `LLM_EMBEDDING_DIMS` env var removed — a Zod transform was
  unreliable across `tsx`/Next's env loaders, and coupling the
  dimension to the code is safer than to an env file.
- **YouTube transcript fallback** shipped:
  `src/services/ingest/adapters/youtube-transcript.ts` — utilities
  for JSON3 parsing, track ranking, watch-page HTML scraping, and
  bracket-balanced `captionTracks` extraction (13 new unit tests).
  `youtube.ts` now walks a three-tier chain
  (Innertube → Info captions → watch-page scrape) and iterates
  ranked English candidates within tiers 2/3 via
  `rankCaptionTracks`, because YouTube often lists a manual English
  track that returns empty while the real content lives on the ASR
  track one position lower.
- **Bug fixes uncovered by the live run:**
  - `src/services/ingest/adapters/article.ts` — em-dash in
    `User-Agent` crashed Node's `fetch` (HTTP headers are
    ByteStrings; Unicode throws `TypeError`). Replaced with ASCII
    hyphen. Added the same guard to `youtube-transcript.ts`.
  - `src/services/ingest/embedder.ts` — `p-retry@8`'s
    `onFailedAttempt` callback now receives `RetryContext` (with
    `ctx.error`) instead of the error directly. Updated accordingly
    and now surfaces `err.cause` to give actionable retry logs.
  - `src/services/ingest/writer.ts` — inlined the `recordRun` helper
    into both transaction paths to resolve a `PgTransaction` vs
    `PostgresJsDatabase` type mismatch.
- **Known blocker acknowledged, not addressed:** YouTube's
  `timedtext` endpoint silently returns HTTP 200 + zero bytes from
  datacenter IPs (and many residential dynamic IPs). The adapter
  detects the empty-body case, walks all ranked tracks, and
  ultimately records a `NotFoundError` so ingestion degrades
  cleanly. A residential-IP proxy is the production answer —
  deferred as out-of-budget. Article and Reddit adapters are
  unaffected, so our corpus coverage doesn't suffer.
- **`scripts/ingest-smoke.ts`** added to lock in the e2e expectation
  — future regressions will surface immediately.
- **`commitlint.config.mjs`**: relaxed `body-max-line-length` and
  `footer-max-line-length` (the 100-char cap rejected legitimate
  bullet lists with package names and URLs). Header limit
  unchanged.
- **`.gitignore`**: reorganised and hardened — anchored IDE/editor
  rules (`/.vscode/`, `/.idea/`, `/.cursor/`) to the repo root so
  they stop shadowing tracked files inside `legacy/`; removed
  conflicting `Icon?` pattern; added caches
  (`.turbo/`, `.swc/`, `.eslintcache`, `.prettiercache`, etc.),
  Husky internals (`.husky/_/`), and common editor scratch files.
- **Docs**: §13 rewritten with the fallback chain details,
  `docs/ingest/README.md` updated (YouTube IP-throttling
  disclaimer, Gemini embedding model, troubleshooting entries for
  the two classes of embedding errors we hit this session), and
  Phase 2 marked ✓ in §19.

### 2026-04-21 — Phase 2 code complete (ingestion)

- **ADR 0003** written: consolidated ingestion onto TypeScript instead of a
  Python sidecar. Reuses Drizzle schema, `LlmProvider`, `pino`, `@/env`,
  `vitest`, and the single CI pipeline. See ADR for the trade-off analysis.
- **`src/services/ingest/`** full module: `types.ts` (protocol + DTOs),
  `chunking.ts`, `hashing.ts`, `embedder.ts`, `writer.ts`, `orchestrator.ts`,
  and three adapters (`youtube`, `reddit`, `article`). Barrel export at
  `index.ts`.
- **Dependencies added:** `youtubei.js@17.0.1`, `@mozilla/readability@0.6`,
  `linkedom@0.18`, `gpt-tokenizer@3.4`, `p-retry@8`, `p-limit@7`.
- **CLI**: `pnpm ingest --phone <slug> [--adapter …] [--url …] [--dry-run]`.
  Entry point `scripts/ingest.ts` with arg parsing + summary print + non-
  zero exit on any adapter error.
- **CI**: `.github/workflows/ingest.yml` — manual dispatch with inputs
  (`phone`, `adapter`, `limit`) and nightly 03:17 UTC cron over a curated
  seed roster.
- **Tests**: 13 new unit tests (chunking × 9, hashing × 4). 23/23 total
  passing. `tsc --noEmit` and `eslint` clean.
- **Docs**: `docs/ingest/README.md` written (architecture, per-adapter
  notes, idempotency, troubleshooting table). §13 of this document
  rewritten around the TS implementation.
- **Known blocker to Phase 2 acceptance**: `youtubei.js`'s
  `getTranscript()` returns HTTP 400 for the discovered Pixel 9 Pro XL
  review video. Orchestrator correctly degrades these to a skipped
  source, but we need a fallback transcript path before calling Phase 2
  done. Options tracked in §13 "Known issues".

### 2026-04-21 — Phase 1 shipped

- Postgres extensions installed: `vector`, `pg_trgm`, `pgcrypto` (pg_cron deferred — needs Supabase dashboard enable on free tier).
- Drizzle migration `0000_light_bromley.sql` applied to Supabase: 12 tables, 8 enums, all FKs, btree + 2 HNSW (cosine) indexes.
- RLS enabled on every table; anon role granted `SELECT` on the public-facing
  set (`phones [active]`, `aspect_definitions`, `aspects`, `sources [active]`,
  `chunks`). Operational tables (logs, cache, rate-limits) remain
  service-role-only.
- `src/features/phones/schema.ts` — Zod `PhoneSpec` schema for runtime validation
  of `phones.spec_json`. Decimal weights (e.g. 185.9 g) supported.
- 7 `aspect_definitions` seeded with retrieval prompts; default weights sum to 1.0
  (validated at seed time).
- 20 phones seeded across budget → flagship → foldable, six brands, 2024–2025
  launches. Spec JSON validated by `PhoneSpec`.
- Orchestrator scripts: `scripts/db-setup.ts` (idempotent), `scripts/db-reset.ts`
  (guarded by `RECSY_ALLOW_DB_RESET=1`), `scripts/db-smoke.ts` (6 acceptance
  checks including HNSW round-trip).
- New package scripts: `db:setup`, `db:reset`, `db:smoke`.
- All Phase 0 quality gates remain green.

### 2026-04-21 — Repository re-rooted

- Moved Phase 0 scaffold from `recsy-v2/` subdirectory to the repo root.
- Old Flutter project preserved under `legacy/`.
- CI workflow + `.gitignore` updated accordingly.
- Husky hooks now bind to the repo `.git/`.

### 2026-04-19 — Phase 0 shipped

- Next.js 16 + React 19 + Tailwind v4 + TS strict scaffolded.
- Design tokens (OKLCH, dark default, AA) wired via `@theme inline`.
- Drizzle schema drafted for all tables.
- `LlmProvider` + `GeminiProvider` + `CachedLlmProvider` landed.
- Pino logger + typed errors + strict env.
- CI (typecheck + lint + test + build) green.
- ADRs 0001 (stack) and 0002 (design tokens) written.
