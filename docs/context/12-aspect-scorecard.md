## 12. Aspect Scorecard Agent

Phase 4 **MVP (shipped)** — see [ADR 0006](../adr/0006-aspect-scorecard-mvp.md),
[ADR 0015](../adr/0015-automated-aspect-scorecard.md), and
[`docs/scorecard/README.md`](../scorecard/README.md). Produces `aspects` rows
from hybrid retrieval + structured LLM extraction. **Automated daily batch**
runs via GitHub Actions (`pnpm scorecard:auto`); manual CLI remains as
`pnpm scorecard:run`.

### Agent graph (MVP pseudocode)

```
for each phone × latest aspect_definition (seven axes):
  query = combine(query_prompts)        // one string, UTF-8 byte cap
  chunks = hybrid_retrieve(phone_id, query, scorecard_knobs)
  if chunks empty:
    upsert neutral aspect (score 5, low confidence, "not enough reviews")
    continue
  extraction = llm.structured(AspectScorecard schema, passages = chunks)
  extraction = validate_chunk_ids(extraction, chunks)  // retry once if needed
  confidence = extraction.confidence + recency_boost(cited chunks only)
  upsert aspects (score = raw = overallScore, quotes, n_supporting, n_dissenting, ...)
```

### Automated batch scheduling (`scorecard:auto`)

The automated pipeline is **not** “score every phone on every run.” It is a
**per-phone queue** in Postgres: each row in `phones` carries
`last_scorecard_at` and `next_scorecard_at`. A daily cron drains phones that
are **due**, up to a fixed batch size, then reschedules each processed phone
for a future run. Over multiple days the full catalog cycles through without
burning Gemini quota on unchanged evidence.

#### When it runs

| Trigger              | Schedule / entrypoint                                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub Actions**   | **Daily at 04:17 UTC** (shifted from 02:17 UTC to prevent concurrent quota collisions with `ingest-tiered.yml`) — `.github/workflows/scorecard-auto.yml` cron (`17 4 * * *`) |
| **Manual (Actions)** | `workflow_dispatch` with optional `limit` (default **20**) and `force` (ignore staleness)                                                                                    |
| **Local / operator** | `pnpm scorecard:auto` — same flags as the script (`--limit`, `--shard`, `--total-shards`, `--force`, `--dry-run`)                                                            |

The workflow uses a **`secrets-gate`** job (see [§18](../CURRENT_STATE.md#18-cicd--deployment)): if
`GEMINI_API_KEY`, `DATABASE_URL`, or Supabase secrets are unset (e.g. forks),
the heavy job is **skipped** instead of failing env validation or calling Gemini
with empty keys.

#### How many phones per run

- Default **`--limit 20`** — at most **20 phones** per cron execution.
- The workflow passes `limit` from `workflow_dispatch` input or defaults to 20.
- Phones beyond the limit stay in the queue for the next day (or the next shard,
  if sharding is enabled).

This caps daily LLM usage: a full 7-aspect scorecard takes ~35–40 seconds per
phone (4.5 s pacing between aspects) plus retrieval/embed calls.

#### Which phones are picked (`pickScorecardPhones`)

Implemented in `src/services/scorecard/scheduler.ts`. On each run the orchestrator
(`scripts/scorecard-auto.ts`) calls `pickScorecardPhones` with `onlyDue: true`
(default):

1. **Status** — `phones.status` in `('active', 'upcoming')` only.
2. **Due** — `next_scorecard_at IS NULL` **or** `next_scorecard_at <= now()`.
   (`NULL` means “eligible immediately,” e.g. never scheduled or bootstrapped.)
3. **Order** — ascending `coalesce(last_scorecard_at, epoch)` — phones scored
   longest ago (or never) first.
4. **Sharding (optional)** — `shardIndex(phone.id, totalShards) === shard` so
   multiple workers can partition the due-set deterministically (default:
   `shard=0`, `totalShards=1`).
5. **Cap** — `slice(0, limit)`.

**Not all phones every day:** if the catalog has 100 active phones and
`limit=20`, it takes ~5 daily runs to touch everyone once, assuming all are
due. In practice, rescheduling (+3 / +7 days below) spreads work so only a
subset is due each morning.

#### After a phone is processed (`markScorecardComplete`)

When a run **succeeds** (`runScorecardForPhone` returns `updated > 0`) or is
**staleness-skipped** (`chunks_unchanged`), `markScorecardComplete` sets:

| Condition                                                    | Next `next_scorecard_at`         |
| ------------------------------------------------------------ | -------------------------------- |
| Phone **ingested within the last 7 days** (`last_ingest_at`) | **+3 days** from completion time |
| Otherwise                                                    | **+7 days**                      |

Also sets `last_scorecard_at` to the completion timestamp.

**Failures stay due:** if **every** aspect fails (`updated === 0`), the phone is
**not** rescheduled — it remains due for the next cron so operators can retry
after fixing quota/schema issues. A **warn** is logged and `failures` counts
toward a non-zero exit code when nothing succeeded.

**Bootstrap:** `bootstrapNextScorecardAt` assigns a jittered first deadline
(~3 days, spread randomly) to phones with `next_scorecard_at IS NULL` so new
catalog rows don’t all hit the same cron.

#### Staleness guard (skip LLM when evidence unchanged)

Before calling the agent, `computeChunkFingerprint` hashes the phone’s chunk IDs
in Postgres (`md5(string_agg(id::text, ',' ORDER BY id))` over `chunks`). If
the fingerprint matches the last successful run in `scorecard_runs` and
`--force` is not set:

- **No Gemini calls** for that phone.
- Logs `skipped (chunks_unchanged)`.
- Inserts **seven** `scorecard_runs` rows (one per `ASPECT_NAMES`) with
  `status: skipped`, `skip_reason: chunks_unchanged`.
- Still calls `markScorecardComplete` (reschedules on the normal +3 / +7 cadence).

Use `--force` (workflow input or CLI) to re-extract despite an unchanged corpus.

#### Cooperation with ingestion (24 h nudge)

Scorecard and ingest are **decoupled crons** but share schedule columns on
`phones`. After `ingest-auto` **writes new chunks** for a phone
(`chunksWritten > 0`), it **pulls forward** `next_scorecard_at` to
**now + 24 hours** — but only if that is **sooner** than the existing deadline
(`next_scorecard_at IS NULL` or `next_scorecard_at > nudgeTarget`). Ingest never
pushes a deadline **later**.

Effect: fresh review evidence is reflected in aspect scores within ~24 h
without waiting for the default +3 / +7 day scorecard cycle. The daily
scorecard cron at 02:17 UTC may still run earlier if the phone was already due.

#### End-to-end flow

```mermaid
flowchart TD
  Cron["scorecard-auto.yml<br/>02:17 UTC daily"] --> Gate{"secrets-gate<br/>configured?"}
  Gate -->|no| SkipWF["Skip job"]
  Gate -->|yes| Auto["scripts/scorecard-auto.ts"]
  Auto --> Pick["pickScorecardPhones<br/>due phones, max limit"]
  Pick --> Empty{"any picks?"}
  Empty -->|no| Done0["exit 0: no phones due"]
  Empty -->|yes| Loop["for each phone"]
  Loop --> FP{"chunk fingerprint<br/>changed?"}
  FP -->|no| Skip["skip LLM<br/>7× scorecard_runs skipped"]
  FP -->|yes| Agent["runScorecardForPhone<br/>7 aspects × ~4.5s"]
  Agent --> OK{"updated > 0?"}
  OK -->|yes| Mark["markScorecardComplete<br/>+3d or +7d"]
  OK -->|no| Retry["stay due<br/>warn + failures++"]
  Skip --> Mark
  Ingest["ingest-auto<br/>chunksWritten > 0"] --> Nudge["next_scorecard_at<br/>= now + 24h<br/>(only if sooner)"]
  Nudge --> Pick
```

#### Telemetry

- **`scorecard_runs`** — per phone × aspect (or skip): `status`, `duration_ms`,
  `score`, `confidence`, `chunk_fingerprint`, `skip_reason`, timestamps.
- Operator deep-dive: [`docs/ImplementationPlans/automated-scorecard-generation.md`](../ImplementationPlans/automated-scorecard-generation.md).

### Full vision (deferred)

- **Multi-query retrieval** — several embeds per aspect (e.g. battery life vs
  charging) fused before the LLM; MVP uses one combined query to cap cost.
- **Recency in scoring** — MVP applies recency only as a small **confidence**
  bump, not 2× evidence weights in the headline 0–10 score.
- **Z-score calibration within price bracket** — peer-normalised scores using
  `aspect_definitions.metadata` (TBD). MVP keeps `score` and `raw_score`
  identical.

### Key properties (unchanged intent)

- **Aspects are data, not code.** To add a new aspect, insert a row in
  `aspect_definitions` with its `query_prompts` and `default_weight`, bump
  `version`, and the next scorecard run picks it up (once `ASPECT_NAMES` and UI
  lists include the new axis).
- **Dissent tracking.** We keep `n_dissenting` and quote counter-examples in
  JSON; the phone page shows summaries and evidence counts once rows exist.
