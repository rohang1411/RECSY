## 13. Ingestion Pipeline (MCP-style adapters)

> **Phase 2 status.** Shipped and hardened. End-to-end verified against a live
> article (10/10 smoke checks, idempotent re-run). YouTube ingestion
> has a three-tier transcript fallback chain; the known YouTube
> datacenter-IP throttling (see "Known issues") is handled by graceful
> per-source skips. Automated tiered scheduling (hot/warm/cold) live per
> [ADR 0014](../adr/0014-automated-ingestion-curation.md). Quota-failure
> resumability and durable per-source failure records added per
> [ADR 0017](../adr/0017-ingestion-resumability-and-intelligent-retry.md).
> See [ADR 0003](../adr/0003-ingestion-typescript.md) for the TypeScript
> pivot rationale and [`docs/ingest/README.md`](../ingest/README.md) for
> the operator's guide.

The ingestion layer lives at `src/services/ingest/` and is **TypeScript-
native**. Earlier drafts of this doc called for a Python sidecar; ADR 0003
documents why we consolidated on one runtime.

### Adapter protocol

```ts
interface SourceAdapter {
  readonly type: 'youtube' | 'reddit' | 'article';
  discover(phone: PhoneRef, opts: DiscoverOpts): Promise<SourceCandidate[]>;
  fetch(candidate: SourceCandidate): Promise<RawSource>;
  chunk(raw: RawSource): RawChunk[]; // pure
}
```

Stages are deliberately fine-grained so adapters are unit-testable against
fixtures without a network or an LLM.

### Catalog spec rules

These decide what a phone's `spec_json` may hold.

- **Sourced facts win.** `src/services/catalog/verified-specs.json` records values checked against cited sources.
  They are applied by every write (flagship sync, promotion, seed) and by `pnpm catalog:apply-verified`, which the
  catalog refresh workflow runs after promotion. Add a source with every value you change.
- **Unknown stays unknown.** No extractor writes `false`, `0` or a guess for something its source does not state.
  `rear_cameras_complete` is set only from checked facts; without it, a missing telephoto is not a "no".
- **One model per value.** Wikipedia infoboxes that cover a series are narrowed to the asked model
  (`adapters/infobox-variants.ts`) before any parser or model reads them.
- **Writes merge, they do not replace.** A refresh never erases a stored value with an empty one, and the flagship
  registry only inserts phones that do not exist.

### Per-adapter specifics

- **YouTube** (`adapters/youtube.ts`). Uses `youtubei.js` (Innertube — no
  API key). Discovery searches `"{brand} {model} review"`, `"camera test"`,
  `"long term review"`; results deduped by video id. Chunking is
  **timestamp-aware**: each chunk carries `start_ts` + an `?t=<sec>`
  anchor so retrieval citations deep-link into the video.

  **Transcript fallback chain** (tries in order, first non-empty wins):
  1. `info.getTranscript()` — Innertube's transcript endpoint (fastest
     when YouTube isn't rotating the endpoint).
  2. Caption tracks on the already-fetched `Info` object, requested as
     `timedtext?fmt=json3`.
  3. Watch-page HTML scrape → `captionTracks` → `timedtext?fmt=json3`
     (same mechanism the YouTube web player itself falls back to).

  Within tiers 2/3 we iterate `rankCaptionTracks` (manual English → ASR
  English → any English → any) because YouTube occasionally lists a
  manual English track whose endpoint returns empty; the actual
  captions are on the ASR track one position lower. Segments are
  passed from `fetch()` → `chunk()` via `RawSource.transient` so
  timestamps survive without bloating `sources.raw_json`.

- **Reddit** (`adapters/reddit.ts`). Reddit's API with app credentials
  (`REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`); without them it finds
  nothing, because reddit.com disallows anonymous bots. Discovery searches an
  allowlist (`r/Android`, `r/GooglePixel`, `r/apple`, `r/iphone`,
  `r/OnePlus`, `r/nothingtech`, …) for the phone model over the last year.
  Thread + top-N comments above `MIN_COMMENT_SCORE`. Spam / karma floors applied.
- **Article** (`adapters/article.ts`). `linkedom` + `@mozilla/readability`
  (same algorithm as Firefox Reader View). It has no discovery of its own:
  URLs come from the editorial feeds (`scripts/source-watch.ts` queues them)
  or the CLI's `--url` flag. Pages are fetched through `PoliteHttp` (`http.ts`):
  one User-Agent that names the bot, robots.txt obeyed, requests spaced per host.
- **Licences** (`licence.ts`). GSMArena text is not collected.

### Orchestration

- `IngestOrchestrator` coordinates `discover → fetch → chunk → embed →
write` per phone × adapter. Candidates fetched serially per adapter (be
  a polite bot). Adapters run serially per phone.
- A URL already stored is not fetched again: a phone already linked to it is
  skipped, and any other phone gets the excerpts that name it, without a
  network or model call. Within one write, `sources.content_hash` (sha256 of
  the normalised body) skips unchanged content. A source marked `removed`
  stays removed.
- Candidates an earlier run settled are not tried again for a while
  (`settled.ts`): an unreadable page for 7 days, a curator rejection for 30,
  a page whose fetch keeps failing for 7. `pnpm ingest --url` tries anyway.
- Phones are told apart by alias (`agents/alias-match.ts`). A bare number
  never matches, an alias such as "9 Pro" needs its brand nearby, and
  "iPhone 16" does not match "iPhone 16 Plus".
- Chunks stay within the token target; a run of text without sentence breaks
  is cut between words.
- Embedding: `ChunkEmbedder` batches 50 texts/call, concurrency 1,
  exponential backoff via `p-retry`.
- Writing: single transaction per source. Chunks that are gone are retired,
  not deleted, and other phones linked to the source keep their excerpts.
- Telemetry: one `ingest_runs` row per **terminal** source attempt
  (`status` ∈ `success | skipped | failed`). Since 2026-05-15, curator /
  embed / disambiguator / fetch failures also call `recordFailedRun` with
  `stage` + `error_code` + optional `retry_after` (not only the writer's
  success/skip path). Hash pre-check against `sources.content_hash` runs
  **before** curator + embed so re-runs do not re-spend quota on unchanged
  URLs.
- Phone-level outcome: `phones.last_ingest_status` set by `ingest:auto`
  (`success` | `partial` | `quota_exhausted` | `failed`).
- Scheduling:
  [`.github/workflows/ingest-tiered.yml`](../../.github/workflows/ingest-tiered.yml)
  — daily 02:17 UTC, four shards, `--tier all` on schedule.
  [`.github/workflows/ingest-resume.yml`](../../.github/workflows/ingest-resume.yml)
  — daily 03:20 UTC, `--resume-failed` for quota / incomplete / empty-corpus
  retries (see [Implementation plan](../ImplementationPlans/ingestion-resumability-and-intelligent-retry.md)).

### Tiered Pipeline Priority Hierarchy

To maximize catalog quality and user value under strict external LLM rate limits (Gemini free-tier 5 RPM and daily quota limits), all automated data pipelines adhere to an explicit three-tier priority hierarchy:

$$\text{Adding new phone of top company} > \text{Adding data of new phone} > \text{Updating data of old phone}$$

**Architectural Rationale & Implementation (`src/services/ingest/scheduler/pick-phones.ts`):**

1. **Never-ingested phones prioritized first (`lastIngestAt === null`):** Newly discovered and promoted phones have an empty corpus. An un-ingested device cannot answer user questions in chat, has no aspect scorecards, and fails semantic recommendation matching. Therefore, brand-new phones jump directly to the front of the ingestion queue regardless of calendar launch date.
2. **Brand priority rank ordering (`brandPriorityRank`):** Within un-ingested phones and across all freshness tiers (`hot` → `warm` → `cold`), phones are sorted by market leader priority: Apple (1) → Samsung (2) → Nothing/CMF (3) → OnePlus/OPPO/Realme (4) → vivo/iQOO (5) → Xiaomi/POCO (6) → Google/Pixel (7) → Motorola (8). High-demand flagships are enriched and ingested before niche devices.
3. **Oldest refresh last:** Only after all brand-new devices have review content ingested does the pipeline allocate quota to refreshing existing active phones based on freshness cadence and oldest `lastIngestAt`.
4. **Cron deconfliction:** Ingest runs at 02:17 UTC, resume runs at 03:20 UTC, scorecard generation runs at 04:17 UTC, and catalog refresh runs at 01:17 UTC, ensuring zero concurrent LLM quota collisions across GitHub Actions workflows.

### Ingestion audit trail (database)

**What we persist today** — useful for “what was ingested, kept, rejected,
and why” without reading raw CI logs:

| Store                                          | What it answers                                                                                                                                                                                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`sources`**                                  | Everything **kept** in the corpus: URL, title, type, `content_hash`, curator fields (`relevance`, `quality`, `sentiment_summary`, `aspects_covered`), `last_fetched_at`. Join `chunks` for embedded text.                                    |
| **`ingest_runs`**                              | Per-URL **attempt** outcomes: `success` (chunks written), `skipped` (`rejected_reason` e.g. curator reject or `unchanged-content`), `failed` (`error`, `error_code`, `stage`). Also `tier`, `discovery_strategy`, timestamps, `duration_ms`. |
| **`phones.last_ingest_at` / `next_ingest_at`** | When the phone was last processed and when the scheduler will pick it again.                                                                                                                                                                 |
| **`phones.last_ingest_status`**                | Last phone-level run: all clean, partial success + errors, all quota-failed, etc.                                                                                                                                                            |
| **`scorecard_runs`**                           | Separate telemetry for aspect scoring (not ingestion).                                                                                                                                                                                       |

**How to inspect**

- `pnpm ingest:report` — CLI digest (counts by adapter/status, top
  `rejected_reason`, quota failures, `last_ingest_status` distribution, overdue phones).
- `pnpm db:studio` — browse `ingest_runs`, `sources`, `chunks` directly.
- **`/internal/pipeline`** (when `INTERNAL_DASHBOARD_ENABLED`) — per-phone
  sources, chunks, and `ingest_runs` via `phone-evidence.ts`.
- **SQL** (Supabase): e.g. `SELECT status, rejected_reason, error_code, stage, count(*) FROM ingest_runs WHERE started_at > now() - interval '7 days' GROUP BY 1,2,3,4`.

**Gaps (not in DB yet)** — still only in **pino** stdout / GitHub Actions logs:

- Candidates **discovered** but never fetched (e.g. adapter returned 0 URLs).
- **Not-found / unusable** skips after fetch (e.g. no YouTube transcript) —
  counted in run summary, usually **no** `ingest_runs` row.
- Full discover list before curator — only per-URL outcomes once fetch starts.

**Future improvement (planned, not shipped):** log every discovered candidate
at discover time (e.g. `ingest_candidates` table or `ingest_runs` row at
`stage='discover'`) so false negatives and “never tried” URLs are queryable.
Tracked in [§20](./20-open-questions.md#20-open-questions--future-work).

### CLI

```
pnpm ingest --phone <slug> [--adapter youtube|reddit|article]
                           [--url <url>] [--limit N] [--dry-run]

pnpm ingest:auto [--tier hot|warm|cold|all] [--limit N]
                 [--shard K] [--total-shards N]
                 [--resume-failed] [--resume-window-days N]
                 [--per-phone-limit N] [--dry-run]

pnpm ingest:report [--days N]
```

`--dry-run` runs discover + fetch + chunk, but skips embedding and DB
writes — useful for validating a new adapter end-to-end without cost.

`--resume-failed` prioritises phones with recent retriable `ingest_runs`
(quota / rate-limit, including legacy rows matched by error text),
`last_ingest_status` in (`partial`, `quota_exhausted`, `failed`), or
**zero chunks** (empty corpus, ignores `next_ingest_at`). Injects known-failed
URLs when failure rows exist; otherwise runs full discovery for that phone.

### Known issues

- **YouTube does not serve transcripts to the scheduled workflows.** Checked on
  2026-12-24: the video reads recorded by the workflows over the previous weeks
  had all failed with "no transcript available", while a home connection read one
  of those same videos through the `yt-dlp` fallback (the three earlier tiers
  returned nothing there either). So video content arrives only when ingestion is
  run from a home connection (`pnpm ingest --phone <slug>`), or once a cookie
  file or residential proxy is configured (`YTDLP_COOKIES_BASE64`,
  `YTDLP_PROXY`; neither is set, and a proxy costs money). The orchestrator
  records each miss as a skipped source, so a run stays green; `ingest:auto`
  raises a workflow warning when a source type could not be read even once.
- **A phone with no sources can stay empty.** `ArticleAdapter` does not search:
  articles come from feeds, which carry recent news only, and Reddit needs
  credentials. An older phone therefore depends on a manual run.
- **`youtubei.js` `getTranscript()` returns HTTP 400** sporadically —
  YouTube rotates the Innertube endpoint every few months. The
  fallback chain above makes this a performance degradation, not an
  outage.
- **`youtubei.js` parser warnings** for novel UI nodes
  (`ShoppingTimelyShelfView`, etc.) spam stdout — non-fatal; a future
  PR may silence them by redirecting the library's logger.
- **Ingestion resumability after Gemini quota exhaustion — mitigated
  (2026-05-15).** Shipped:
  [`docs/ImplementationPlans/ingestion-resumability-and-intelligent-retry.md`](../ImplementationPlans/ingestion-resumability-and-intelligent-retry.md)
  (migration `0004_equal_sauron.sql`). Embed/curator/disambiguator/fetch
  failures write `ingest_runs` with `status='failed'`, `stage`, `error_code`
  (`quota_exceeded`, `rate_limit`, …), and `retry_after` for quota. Hash
  pre-check skips curator + embed when `sources.content_hash` is unchanged.
  `pnpm ingest:auto --resume-failed` + `ingest-resume.yml` (03:20 UTC) retry
  failed / incomplete / empty-corpus phones. **Residual:** runs **before**
  this deploy have no tagged failure rows — use `--resume-failed` (includes
  empty corpus + legacy error-text match) or `pnpm ingest --phone <slug>`.
  Multiple API keys (`GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, `GEMINI_API_KEY_4`) still help avoid
  hitting the daily cap.
- **Ingestion audit trail incomplete for early pipeline stages.** We do
  **not** persist every discovered URL or every not-found skip in
  `ingest_runs` (see [Ingestion audit trail](#ingestion-audit-trail-database)).
  Operational detail for those cases lives in **pino** logs (local terminal or
  GitHub Actions job output), not Postgres. Planned: discover-time candidate
  logging.
- **No long-term central log store for the app.** Structured logs (`pino`) go
  to stdout only — not written to the database. Vercel deployment logs (if
  hosted) and GitHub Actions retention apply; there is no built-in Datadog/Loki
  pipeline unless configured separately. See [§16 Logging](../CURRENT_STATE.md#logging-pino).
