# RECSY v2 — Current State

> **What this is.** The short, current description of RECSY v2: what it is, how it is built, and the rules for changing it.
> It replaces the old single-file `docs/RECSY_V2_PROJECT_CONTEXT.md` (about 600 KB), which was split in WP-51.
> Everything that was in that file still exists, moved word for word into the area docs and logs linked below.
> For agent instructions (commands, invariants, where to change what) read [`../AGENTS.md`](../AGENTS.md) first.

> **Trust note.** Section 17 and several older entries once contained fabricated or unmeasured figures. They are retracted and
> marked in place; the originals are kept only for history in
> [`Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md`](./Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md). Do not trust any figure
> in these docs that has no `[run:<id>]` reference.

## Section map

Old section numbers (`§N`) are still used across ADRs, plans and reports. This table says where each one lives now.

| Old §  | Topic                                               | Where it lives now                                                                           |
| ------ | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| top    | Long phase "Status" narrative (history)             | [`context/phase-status-history.md`](./context/phase-status-history.md)                       |
| 1–5    | Summary, origin, vision, defensibility, users       | this file                                                                                    |
| 6      | Feature inventory                                   | [`context/06-feature-inventory.md`](./context/06-feature-inventory.md)                       |
| 7, 8   | Architecture, tech stack                            | this file                                                                                    |
| 9      | Data model                                          | [`context/09-data-model.md`](./context/09-data-model.md)                                     |
| 10, 11 | Retrieval and Q&A, recommender                      | this file                                                                                    |
| 12     | Aspect scorecard agent                              | [`context/12-aspect-scorecard.md`](./context/12-aspect-scorecard.md)                         |
| 13     | Ingestion pipeline                                  | [`context/13-ingestion-pipeline.md`](./context/13-ingestion-pipeline.md)                     |
| 14     | LLM infrastructure                                  | [`context/14-llm-infrastructure.md`](./context/14-llm-infrastructure.md)                     |
| 15, 16 | Design system, observability and security           | this file                                                                                    |
| 17     | Testing and evaluation (contains retractions)       | [`context/17-testing-and-evaluation.md`](./context/17-testing-and-evaluation.md)             |
| 18     | CI/CD and deployment                                | this file                                                                                    |
| 19     | Project phases and progress                         | [`context/19-project-phases.md`](./context/19-project-phases.md)                             |
| 20     | Open questions and risk register                    | [`context/20-open-questions.md`](./context/20-open-questions.md)                             |
| 21     | Glossary                                            | this file                                                                                    |
| 22     | Change log (append-only, quarterly)                 | [`context/logs/`](./context/logs/): `change-log-2026-Q2.md`, `-Q3.md`, `-Q4.md`              |
| 23     | Issues log (frozen archive, then quarterly)         | [`context/logs/issues-log-archive-2026-12.md`](./context/logs/issues-log-archive-2026-12.md) |
| 24     | Development and documentation rules                 | this file (24.1 rewritten in WP-51)                                                          |
| 25     | Pending tasks and refactors                         | [`context/25-pending-tasks.md`](./context/25-pending-tasks.md)                               |
| 26     | Supabase egress quota breach and optimization       | [`context/26-egress-quota-breach.md`](./context/26-egress-quota-breach.md)                   |
| 27     | Multi-user platform                                 | [`context/27-multi-user-platform.md`](./context/27-multi-user-platform.md)                   |
| 28     | Security architecture and audit findings            | [`context/28-security-architecture.md`](./context/28-security-architecture.md)               |
| 29     | API latency, caching, clean design (Plan 26)        | [`context/29-api-latency-caching.md`](./context/29-api-latency-caching.md)                   |
| 30     | Citation tracing and provenance (Plan 28)           | [`context/30-citation-tracing.md`](./context/30-citation-tracing.md)                         |
| 31     | Quota enforcement and usage telemetry               | [`context/31-quota-enforcement.md`](./context/31-quota-enforcement.md)                       |
| 32     | Source expansion and comparison (Plan 29)           | [`context/32-source-expansion.md`](./context/32-source-expansion.md)                         |
| 33     | GitHub Actions pipelines and operations remediation | [`context/33-github-actions-pipelines.md`](./context/33-github-actions-pipelines.md)         |

## 1. Executive Summary

**RECSY v2** is a web-first, AI-native smartphone companion that combines two
experiences on one site:

- **Conversational recommender.** The landing page is a chat intake. A user
  describes what they care about in plain English; an LLM extracts structured
  requirements; the pipeline ranks active phones (aspects + filters + optional
  `spec_embedding` cosine) and returns three diverse picks with links to detail
  pages.
- **Per-phone consensus engine.** Each phone has a dedicated page with a
  seven-axis aspect scorecard (camera, battery, performance, display, build,
  software, value) aggregated from YouTube, Reddit, and editorial reviews —
  and a chat Q&A where every answer is grounded in cited source excerpts
  (YouTube deep-links include timestamps).
- **Internal Pipeline Observatory.** An internal-only, narrative-driven dashboard (`/internal/pipeline`) that visualizes the entire RECSY data lifecycle for presentations, featuring live database metrics and pre-computed pipeline replays.

**Stack summary.** Next.js 16 · Drizzle ORM → Supabase Postgres + pgvector ·
Gemini 3 Flash Preview / 2.5 Pro via Vercel AI SDK · TypeScript ingestion adapters
(`youtubei.js` · Reddit public JSON · `@mozilla/readability` + `linkedom`).
Runs entirely on free tiers.

**This is a portfolio/learning project.** See
[§4 Honest Defensibility Statement](#4-honest-defensibility-statement). The
goal is to ship a production-quality application, not to out-compete
general-purpose LLMs at the review-summarisation task.

## 2. Origin Story

The original **RECSY** was a 2020 undergraduate project: a Flutter mobile app
that asked the user 6–8 preference questions, fed them to a bespoke Keras
model exported to TensorFlow Lite, and returned a recommended smartphone. The
dataset was a hand-curated CSV; ~100 phones.

By 2026 this approach is dead. Users ask ChatGPT/Gemini the same question and
get a synthesised answer sourced from the live web. The app's value
proposition — "ask questions, get a phone" — has been fully absorbed by
general-purpose assistants.

The original project files live under [`legacy/`](../legacy) for reference.

**What we keep from v1.**

- The _recommender_ as the primary entrypoint (spiritual continuity).
- Brand colors (orange + cyan/turquoise), re-authored in OKLCH.
- The insight that users want picks, not endless listicles.

**What we throw out.**

- The Flutter stack (mobile-first, app-store distribution).
- The bespoke ML pipeline (LLMs subsume that work).
- The static CSV (replaced by a living corpus of source-backed chunks).

## 3. Product Vision & Positioning

**One-liner.** "Ask what matters. Get the phone that actually fits you —
grounded in real reviews, with receipts."

**What the user gets.**

- A **pick**, not a list. Top 3 phones, ranked, with a headline and explicit
  trade-offs for each.
- A **receipt for every claim.** No floating statements. If we say "the X95
  has the best battery in its price bracket," it links to the reviewer clip
  that said so, with a timestamp.
- A **plain-English Q&A** on each phone page that answers follow-ups grounded
  in the corpus, with inline citations.

**Explicit non-goals.**

- Not a used-phone marketplace.
- Not a price-tracker / deal site (initially).
- Not a forum / social product.
- Not trying to beat Rtings / GSMArena at technical specs — we _cite_ them.

## 4. Honest Defensibility Statement

Generalist LLMs (GPT-5.x, Gemini 2.5+, Claude 4.x) can already summarise phone
reviews from web search. Within 12 months they will do it better than any
bespoke pipeline we can build on a free tier. **We accept this.**

RECSY v2 is therefore shipped as a **portfolio / learning project** with these
intentional goals:

1. **Demonstrate modern retrieval + agent engineering** end-to-end — hybrid
   RAG, structured-output agents, MCP-style ingestion adapters, LLM response
   caching, observability.
2. **Produce a polished, self-contained product** that a recruiter or
   collaborator can use, inspect, and form an opinion from.
3. **Build muscle** around the full production cycle: strict TypeScript, DI,
   migrations, RLS, ADRs, CI, testing, LLM evaluation.

Durability features we _do_ invest in (because they're good engineering, not
moats):

- **Transparent methodology** — aspect definitions, weights, and retrieval
  prompts are data (`aspect_definitions`) not code, versioned and auditable.
- **Citation fidelity** — claim-level citation validation in the chat
  pipeline (a claim without a supporting chunk is rejected).
- **Source-tier awareness (deferred)** — the schema leaves room for a future
  reputation signal per source.

## 5. Target Users & Use Cases

### Primary persona — "overwhelmed buyer" (Rahul, 27, India/US/UK/global English)

Has a rough budget, three or four non-negotiables, and 45 minutes before
pulling the trigger on a phone they'll live with for 2 years. Doesn't want
to watch four 30-minute reviews. Trusts picks more than rankings.

### Secondary persona — "skeptical researcher"

Already has a shortlist; wants to stress-test it. Lands on `/p/<slug>` pages,
opens the consensus scorecard, asks specific follow-ups ("does the camera
struggle at night?", "is the battery really that good?").

### Tertiary — "just browsing"

Lands on `/browse`, filters by price & form factor. (Phase 3+.)

### Quaternary — "reviewers and collaborators"

Lands on `/internal/pipeline` to inspect the system architecture, live corpus metrics, and data pipeline walkthroughs without reading the codebase.

### Core user flows

| #   | Flow                     | Entry                            | Exit                                       |
| --- | ------------------------ | -------------------------------- | ------------------------------------------ |
| U1  | Conversational recommend | `/` landing chat                 | 3-card pick → click through to `/p/<slug>` |
| U2  | Consensus & Q&A          | `/p/<slug>`                      | Answer with citations → buy-link / browse  |
| U3  | Browse & filter          | `/browse` (Phase 3+)             | Phone page                                 |
| U4  | Compare two phones       | `/compare/<a>-vs-<b>` (Phase 5+) | Phone page                                 |
| U5  | System architecture demo | `/internal/pipeline`             | Pipeline walkthrough                       |

### Non-users we explicitly decline to serve

- Users wanting a used-phone price valuation.
- Users wanting a storefront checkout.
- Users under ~$150 budget in unsupported regions (Phase 1 seed list skews
  global-flagship; regional depth comes later).

## 7. System Architecture

High-level:

```mermaid
flowchart LR
  subgraph Ingest["Ingestion (GitHub Actions / local)"]
    YT["YouTube adapter<br/>(MCP-style)"] --> Chunker
    RD["Reddit adapter<br/>(MCP-style)"] --> Chunker
    ART["Article adapter<br/>(MCP-style)"] --> Chunker
    Chunker --> Embedder["Gemini gemini-embedding-001 (768 dim)"]
    Embedder --> PG[("Supabase<br/>Postgres + pgvector + pg_trgm")]
  end

  subgraph Batch["Scorecard (daily cron)"]
    PG --> AgentGraph["Aspect agent graph<br/>retrieve → extract → aggregate → calibrate"]
    AgentGraph --> PG
  end

  subgraph Recommend["Recommender flow"]
    UserIntake["/ landing chat"] --> Extractor["Preference extractor<br/>Gemini structured output"]
    Extractor --> Retriever["Candidate retrieval<br/>spec filters + aspect scores + semantic"]
    Retriever --> Ranker["Ranker<br/>weighted score + LLM tie-breaker"]
    Ranker --> RecUI["Top-3 recommendation cards"]
  end

  subgraph Serve["Next.js on Vercel"]
    UserIntake
    RecUI --> PhonePage["/p/[slug] phone page"]
    PhonePage --> ChatAPI["/api/ask"]
    ChatAPI --> PG
    ChatAPI --> Gemini["Gemini 2.5 Flash/Pro"]
    Extractor --> Gemini
    Ranker --> Gemini
    Retriever --> PG
    PipelineDash["/internal/pipeline dashboard"] --> PG
  end
```

### Runtime boundaries

| Layer                                       | Runtime                  | Notes                                                                                             |
| ------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| Edge (`middleware.ts`, future rate-limiter) | Edge                     | Supabase REST only (cannot use `postgres` driver)                                                 |
| Route handlers & server components          | Node.js                  | Drizzle + `postgres` driver OK                                                                    |
| Ingestion pipeline                          | Node.js / GitHub Actions | TypeScript adapters (see [ADR 0003](./adr/0003-ingestion-typescript.md)); writes via service role |

### Data flow (simplified, user asks a question on a phone page)

1. Browser → `POST /api/ask` `{ phoneSlug, query }`
2. Zod validates input; trace id created; rate limit checked.
3. Server fetches phone by slug; builds a retrieval context scoped to its
   chunks.
4. Hybrid retrieval: embedding cosine top-K + FTS top-K + RRF; MMR dedup;
   source-coverage; LLM rerank.
5. Gemini Flash streams answer with citations; we validate each claim has a
   supporting chunk id.
6. Response streamed to client; query logged to `chat_queries` for analytics.

## 8. Tech Stack

### Frontend

| Concern   | Choice                                           | Version | Why                             |
| --------- | ------------------------------------------------ | ------- | ------------------------------- |
| Framework | Next.js (App Router)                             | 16.2    | RSC, typed routes, streaming    |
| Runtime   | React                                            | 19.2    | Concurrent features, `use`      |
| Language  | TypeScript (strict + `noUncheckedIndexedAccess`) | 5.9     | Catch bugs early                |
| Styling   | Tailwind CSS                                     | 4.2     | CSS-first config, native OKLCH  |
| Theme     | `next-themes`                                    | 0.4     | Dark default, `data-theme` attr |
| Icons     | `lucide-react`                                   | 1.x     | Tree-shakable                   |
| Animation | `motion` (fka Framer)                            | 12.x    | `prefers-reduced-motion` aware  |
| Forms     | `react-hook-form` + Zod                          | TBD     | Added Phase 5 intake            |
| State     | `@tanstack/react-query`                          | 5.x     | Client caching                  |
| Toast     | `sonner`                                         | 2.x     | Accessible                      |

### Backend / data

| Concern              | Choice                  | Version         | Why                                                   |
| -------------------- | ----------------------- | --------------- | ----------------------------------------------------- |
| DB                   | Supabase Postgres       | 17.6            | Free tier + pgvector                                  |
| Vector search        | pgvector (HNSW, cosine) | latest          | No extra infra                                        |
| Text search          | `pg_trgm` + tsvector    | built-in        | Hybrid with vector                                    |
| Scheduler            | `pg_cron`               | latest          | Cache eviction, cleanup                               |
| ORM                  | Drizzle                 | 0.45            | Type-safe, migration-first                            |
| Auth                 | Supabase Auth           | `@supabase/ssr` | Server route handlers only; 0 client bundle SDKs      |
| Payments             | Stripe                  | Node SDK        | Hosted Checkout, Customer Portal & webhook processing |
| Bot Protection       | Cloudflare Turnstile    | HTTP API        | Lightweight server verification for sign-in routes    |
| Least-Privilege Role | `recsy_app`             | DB Role         | Runtime role with DDL revoked (`REVOKE CREATE`)       |
| Driver               | `postgres` (Porsager)   | 3.4             | Fast, `prepare: false` for pgbouncer                  |

### AI

| Concern           | Choice                                                           | Version    | Why                                                                 |
| ----------------- | ---------------------------------------------------------------- | ---------- | ------------------------------------------------------------------- |
| Model Gateway     | `ModelGatewayProvider` (`src/services/llm/gateway/`)             | Custom     | Dynamic semantic routing, multi-provider key pooling, quota pacing  |
| Primary Baseline  | `@ai-sdk/google` → `gemini-3-flash-preview`                      | 3.x        | Free tier, 1M context window, fast structured output & synthesis    |
| Fast Tier Models  | Groq (`llama-3.1-8b-instant`), Cerebras (`llama3.1-8b`)          | OpenAI     | Ultra-low latency (~150ms) spec extractions, 100% free tier         |
| Balanced Tier     | Gemini 3 Flash, Groq (`llama-3.3-70b`), NVIDIA (`llama-3.3-70b`) | OpenAI/SDK | High-quality conversational search, disambiguation, scorecard       |
| Deep Reasoning    | Gemini 2.5 Pro (`gemini-2.5-pro`), NVIDIA (`deepseek-r1`)        | OpenAI/SDK | Complex trade-off analysis, ranker tie-breaking, evaluation sweeps  |
| Embeddings        | `gemini-embedding-001`                                           | —          | 768 dim (Matryoshka-truncated), free tier, hardcoded in `gemini.ts` |
| Schema Validation | Zod v4 + JSON Sanitizer                                          | 4.x        | Runtime validation, resilient markdown block stripping              |

### Ingestion (Phase 2 — shipped 2026-04-21)

TypeScript on the same Node.js toolchain as the web app (see
[ADR 0003](./adr/0003-ingestion-typescript.md) for why we dropped the
Python sidecar plan). Key libraries: `youtubei.js` (YouTube/Innertube,
no API key), `@mozilla/readability` + `linkedom` (article extraction),
`gpt-tokenizer` (token-bounded chunking), `p-retry` + `p-limit`
(batched embedding with backoff).

### DevOps

| Concern         | Choice                                     |
| --------------- | ------------------------------------------ |
| Package manager | pnpm 10                                    |
| Logging         | `pino` structured JSON                     |
| Error tracking  | Sentry (optional, env-gated)               |
| Analytics       | Vercel Analytics (future)                  |
| Host            | Vercel (Hobby)                             |
| CI              | GitHub Actions                             |
| Tests           | Vitest (unit) · Playwright (E2E, Phase 3+) |
| Pre-commit      | Husky + lint-staged + commitlint           |

## 10. Retrieval & Chat Q&A Pipeline

Phase 3 deliverable — **MVP shipped 2026-04-21.** Code:
`src/services/retrieval/`, `src/services/chat/`, `POST /api/ask`,
`src/app/p/[slug]/`. Design: [ADR 0004](./adr/0004-hybrid-retrieval.md),
[operator guide](./retrieval/README.md).

High-level steps (implemented):

1. **Input validation.** Zod parses `{ phoneSlug, query }`; `query` byte
   length ≤ `MAX_CHAT_MESSAGE_BYTES` (4 KB); `X-Trace-Id` on responses.
2. **Rate limit.** Client IP from `x-forwarded-for` / `x-real-ip`, SHA-256
   hashed; sliding window `ASK_RATE_LIMIT_WINDOW_MS` with max
   `ASK_RATE_LIMIT_MAX` requests per window; atomic upsert into
   `rate_limits` (unique on `key, window_start`).
3. **Hybrid retrieval** — vector + FTS → RRF → MMR → source-coverage clamp
   (constants in `src/lib/constants.ts` align pre/post K and λ with the
   product defaults).
4. **Evidence gate.** Weak retrieval ends in "not enough evidence" instead of a
   guess (`crag-gate.ts`, `abstention-model.ts`).
5. **Answer generation.** `runPhoneQnaStream` with `[c:<chunkId>]` inline tags.
   A stream guard drops tags that do not point at retrieved passages. The
   `ask_streaming` platform flag (default `off` in code) decides whether tokens
   reach the browser as they arrive.
6. **Response.** `application/x-ndjson`: `meta`, `delta`, `done` (resolved
   citations, usage).
7. **Logging.** Best-effort insert into `chat_queries`; ratings go to
   `chat_feedback`.

**Optional:** `RETRIEVAL_LLM_RERANK=true` adds a structured Flash rerank after
MMR (see `src/services/retrieval/llm-rerank.ts`); failures fall back to MMR +
coverage with `debug.llmRerank.applied = false`.

**Explicitly not in MVP:** intent guard, HyDE, multi-window rate limits.
`CachedLlmProvider` wraps `chat()` / `structured()` when enabled; streaming
`chatStream` bypasses cache by design (we use blocking generation for
citation validation).

## 11. Recommender Pipeline

Since Plan 35, recognised hardware features are checked against the spec with three outcomes (yes, no, unknown),
and unconfirmed must-haves are shown to the user instead of being assumed. Budgets use stored exchange rates. The
description below predates this; the code in `match.ts` and `hard-features.ts` is authoritative.

Phase 5 **MVP (shipped 2026-04-21)** — [ADR 0007](./adr/0007-recommender-mvp.md),
[`docs/recommender/README.md`](./recommender/README.md). The live path uses
**Flash** structured extraction, **SQL + spec-json** candidate filtering, and
**aspect-weighted** scores; `spec_embedding` semantic retrieval and **Pro**
tie-break are documented below as **full vision** / deferred.

### Stage A — Preference extraction (`UserRequirements`)

Structured-output Gemini Flash call. Zod schema:

```ts
interface UserRequirements {
  budget_usd: { min?: number; max: number } | null;
  priorities: Array<{
    aspect: 'camera' | 'battery' | 'performance' | 'display' | 'build' | 'software' | 'value';
    weight: number; // after normalise: 0–1, sum 1; prior to that, any nonnegative scale
  }>;
  must_haves: string[];
  deal_breakers: string[];
  use_cases: string[];
  form_factor: {
    screen_size_range_in?: [number, number]; // after normalise; the LLM schema uses
    // screen_size_min_in / screen_size_max_in (no tuple) for Gemini `responseSchema`
    weight_max_g?: number;
    foldable?: boolean;
  };
  brand_preference: { liked: string[]; disliked: string[] };
  confidence: number; // 0–1
  clarifying_question?: string; // present iff confidence < threshold
}
```

The **runtime** shape above is what `normalizeUserRequirements` returns. The
Zod `userRequirementsSchema` used with `generateObject` is more permissive on
**LLM output** (e.g. title-case aspect names, `budget_usd` as a single number
or string currency, `null` for optional objects) so a single model quirk does
not trip `LLM_SCHEMA_VIOLATION` on every request; see
[`docs/recommender/README.md`](./recommender/README.md) (“Stage A: structured
`UserRequirements`”).

Multi-turn sessions merge requirements across turns. If
`confidence < RECOMMENDER_CLARIFY_THRESHOLD` (0.6), emit
`clarifying_question` and wait for next user message.

**2026-05-18 hardening:** after the LLM returns, the recommender now runs a
deterministic guard merge in `src/services/recommender/requirements-merge.ts`.
The guard preserves facts from previous turns and directly extracts
high-confidence facts from the latest user message: budget amounts,
camera/battery/performance/display/software/value priorities, Android/iPhone
platform preference, common must-haves, brand likes/dislikes, form-factor hints,
and explicit "start over" resets. This is intentionally layered _after_ the LLM:
Gemini can still interpret fuzzy shopper language, but TypeScript owns concrete
state preservation so a short follow-up like "I prefer Android" cannot drop the
already-known "$1200 + camera" context. The orchestrator also prevents
back-to-back clarification loops: once a prior clarify turn exists, the next
turn is promoted to broad results instead of asking another question.

### Stage B — Candidate retrieval

**MVP (implemented):**

1. **Hard filter** by parsed `spec_json` + `msrp_usd` (budget min/max, foldable,
   screen-size range, max weight) and **disliked brands**.
2. **Deal-breakers** — substring match on a compact haystack; **exclude** hits.
3. **Must-haves** — keyword overlap **soft multiplier** on the composite score
   (reduces false-empty sets from literal matching).
4. **Aspect score join** — weighted `aspects.score` with user priorities;
   missing explicit priorities use **`aspect_definitions.default_weight`**
   (latest version per axis).
5. **Optional semantic bump** — when at least one active phone has
   `spec_embedding`, embed `buildRecommenderQueryText(requirements)` once and
   add a **bounded additive** term from cosine vs each phone’s stored vector
   (phones without a vector get **no** bonus for that part). Backfill:
   `pnpm spec-embed:backfill` (not part of `db:setup`).
6. **Diversity** — at most **two** phones per **brand** in the top **three**
   picks.

**Full vision (deferred):**

- **Deeper semantic retrieval** (e.g. re-rank top-K from HNSW on `spec_embedding`
  alone, or multi-vector fusion) if offline eval shows gain over additive cosine.
- **Regional** hard filter via `region_availability` once intake captures region.

### Stage C — Ranking

**MVP:** deterministic composite score only; picks persisted on
`recommendation_turns` (`intent: recommend`, `picks`, `candidate_phone_ids`).

**Full vision (deferred):** if top candidates are within a narrow band, **Gemini
Pro** (or equivalent) structured **tie-break** returning richer `RecommendationSet`
copy; **feedback** rows on `recommendation_feedback` for offline eval.

### Fallback rules

**Current behavior:** preserve the user's budget and form-factor constraints.
Candidates without a verifiable price cannot pass an active budget limit. If
no candidate fits, return no picks and show the no-match UI; do not silently
widen the budget or drop the requested form factor.

## 15. Design System

See [ADR 0002](./adr/0002-design-tokens.md).

- **Tokens are hex, not OKLCH.** Source of truth: `src/styles/theme.css` (aliased into Tailwind v4 by `@theme inline` in `src/app/globals.css`). Corrected 2026-10-21; earlier text here claimed OKLCH tokens and a light/dark toggle, which the code does not implement.
- **Forced dark.** `ThemeProvider forcedTheme="dark"`; `data-theme='light'` and `'dark'` resolve to the same values, so there is **no light theme**. `ThemeToggle.tsx` exists but must not be surfaced in new UI.
- **Palette.** Background `#000000`, foreground `#e2e2e2`, primary `#ffffff`, **accent `#d86b38` (burnt orange; 6.1:1 on black)**, warning `#ffd166`, success `#a7f3d0`, destructive `#ffb4ab`, control border `outline #8e9192`, decorative divider `outline-variant`/`border #444748` (2.2:1, decorative only), surfaces `#0e0e0e / #131313 / #1b1b1b / #1f1f1f / #2a2a2a / #353535`.
- **Sharp corners everywhere.** `* { border-radius: 0 !important }`; `--radius: 0px`.
- **Semantic tokens only** (`bg-background`, `text-primary`, `border-outline-variant`, `text-accent`, ...): no hex in feature code.
- **Motion tokens.** `--motion-fast 150ms`, `--motion-medium 260ms`, `--motion-slow 520ms`, `--ease-editorial`, `--ease-schematic`; `prefers-reduced-motion: reduce` collapses animations globally. Library: `motion` (`motion/react`), currently used only in `/internal/pipeline`.
- **Vocabulary.** `.meta-label` (mono 11px uppercase), `.display-heading`, `.interactive-panel`, `.accent-hairline`, `.heading-scanline`, `.scan-beam`, `BrutalistButton`/`BrutalistLinkButton`, `SideNav`, 40px 1px grid body background.
- **Typography.** Inter (body), Hanken Grotesk 700/800 (display, uppercase), JetBrains Mono (labels, telemetry, buttons), all via `next/font/google`.
- **WCAG AA** for text pairs; control boundaries use `outline` (not `outline-variant`).
- Multi-user UI additions (quota HUD, auth sheet, pricing, account) are specified in plan 25, Section 12, using exactly these tokens.

## 16. Observability, Ops & Security

### Logging (pino)

- JSON per line, one `logger` singleton, `logger.child({...})` per request.
- Standard bindings: `traceId`, `route`, `phoneSlug`, `sessionId` where
  applicable.
- Redacted paths: `password`, `apiKey`, `token`, `authorization`, `cookie`,
  `headers.authorization`.
- Dev runs through `pino-pretty`; prod emits raw JSON (Vercel drains).
- Level controlled by `LOG_LEVEL` (e.g. `debug` for per-adapter discovery,
  embed retries, hash pre-check skips).

**Where logs go (nothing is saved in Postgres by default)**

| Context                                                               | Where to look                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Local scripts** (`pnpm ingest:auto`, `pnpm dev`)                    | Terminal stdout                                                     |
| **GitHub Actions** (ingest-tiered, ingest-resume, scorecard-auto, CI) | Repo → Actions → workflow run → job log (~90 day retention)         |
| **Vercel** (deployed Next.js)                                         | Project → Logs / Observability (per-request API routes)             |
| **Errors only**                                                       | Optional Sentry (`SENTRY_DSN`) — exceptions, not full ingest traces |

**Ingestion vs database audit:** Use **`ingest_runs` + `sources`** for durable
“what was kept / rejected / failed and why” (see [§13 Ingestion audit trail](./context/13-ingestion-pipeline.md#ingestion-audit-trail-database)).
Use **logs** for step-by-step narrative: discovery counts, dry-run lines,
per-URL curator decisions before they hit the DB, and adapter warnings
(e.g. YouTube `timedtext` empty body).

### Error reporting

- Sentry optional, `SENTRY_DSN` env-gated.
- All exceptions normalise to `AppError` subclasses at API boundaries
  (see [`src/lib/errors.ts`](../src/lib/errors.ts)).

### Env validation

- `@t3-oss/env-nextjs` + Zod at [`src/env.ts`](../src/env.ts).
- ESLint rule forbids `process.env.*` outside `src/env.ts`, config files,
  and scripts — prevents a class of configuration drift bugs.

### Security

- **RLS default-deny & privilege hardening** (`drizzle/migrations/0011_rls_security_hardening.sql`) on all operational and internal tables; table mutation revoked from `anon`/`authenticated`; vector column SELECT privileges revoked for anonymous roles.
- **Operator session authentication** (`src/services/internal/auth.ts`) protecting `/internal/*` routes and internal APIs via HttpOnly cookie `recsy_operator_session` signed with constant-time HMAC-SHA256. Unauthenticated requests render login without executing database queries.
- **Hosted evaluation workload guard** (`src/services/eval/workload-guard.ts`) enforcing `assertEvaluationDatabaseSafety` across all evaluation scripts, rejecting hosted Supabase connections for synthetic load sweeps or schema staging.
- **Database connection pooling & timeouts** (`src/services/db/client.ts`): Serverless pool capped at `max: 2`, `idle_timeout: 20s`, `connect_timeout: 10s`, and static `application_name: 'recsy_app'` to prevent connection pool starvation.
- **Retention pruning & DB hygiene** (`scripts/db-prune.ts`, `pnpm db:prune`): Bounded batch pruning (500 rows per transaction) for aged events, evaluation runs, expired LLM cache entries (>30 days), and inactive anonymous recommendation sessions (>90 days).
- **IP rate-limiting** via `rate_limits` table (Phase 3 wires this into
  route handlers).
- **Security headers** in `next.config.ts`: X-Frame-Options DENY, nosniff, Referrer-Policy strict-origin-when-cross-origin, Permissions-Policy locked down, HSTS 2y preload, Cross-Origin-Opener-Policy same-origin, Cross-Origin-Resource-Policy same-site, Cache-Control private no-store on sensitive routes.
- **Content-Security-Policy (staged rollout)**: Active in Phase 1 Report-Only mode (`Content-Security-Policy-Report-Only`), reporting to `POST /api/csp-report` (rate-limited, sanitized logging). Phase 2 enforced rollout follows 14 days of clean reports without regressions.
- **No raw IPs stored** — sha256 hash only.
- **Privacy and Data Protection**: Multi-user accounts implemented with user profiles, device UUIDs (`__Host-recsy_did`), and hashed IP prefixes. Personal data inventory, GDPR export (`POST /api/account/export`), and 30-day delayed account deletion (`POST /api/account/delete`, `scripts/account-maintenance.ts`) implemented per Plan 25 Section 10.4/10.5.
- **Service-role key** (`SUPABASE_SERVICE_ROLE_KEY`): Restricted strictly to `src/services/auth/admin-client.ts` with an ESLint `no-restricted-imports` guard, used solely for deleting the Supabase auth user during account deletion maintenance. Never leaked to client bundles or logs.
- **Least-privilege runtime role (`recsy_app`)**: Migration `0015_recsy_app_role.sql` provisions a dedicated `recsy_app` login role for the Vercel web runtime. Disallows DDL (`REVOKE CREATE ON SCHEMA public`), restricts queries strictly to application tables in `public`, executes application functions, and completely revokes access to internal schemas (`auth`, `storage`, `cron`, `vault`). See `docs/deployment/least-privilege-db-role.md`.
- **Row-level security and server-only access**: All 14 multi-user and operational tables have RLS enabled with default-deny; all write and execute privileges are revoked from `anon` and `authenticated`. Browser never communicates directly with the database; Supabase PostgREST Data API is disabled in production. Anti-CSRF (`assertSameOrigin`) guards all non-GET API and auth endpoints.

## 18. CI/CD & Deployment

### CI Workflows

Continuous Integration runs on every pull request and push to `master`:

#### 1. Main Quality Gate (`.github/workflows/ci.yml`)

1. **Prettier check** (`pnpm format:check`)
2. **Audit production dependencies** (`pnpm audit --prod --audit-level=high`)
3. **Secret scanning** via Gitleaks (`gitleaks-action@v2` with `fetch-depth: 0`)
4. **ESLint** (`pnpm lint`)
5. **Strict Typecheck** (`pnpm typecheck` / `tsc --noEmit`)
6. **Vitest unit test suite** (`pnpm test` — 158 test files, 950+ unit tests)
7. **Next.js production build** (`pnpm build`)
8. **Client bundle budget audit** (`pnpm check:bundle` enforcing 0 client `@supabase/*` or `stripe` imports)
9. **Legal compliance checks** (`pnpm check:legal`)
10. **Playwright E2E** (`e2e` job) — containerized environment with Chromium, testing SSR phone pages and conversational recommendations.

#### 2. Database Integration Tests (`.github/workflows/db-tests.yml`)

1. **PostgreSQL 16 container** with `pgvector` (`pgvector/pgvector:pg16`).
2. **Schema & migrations bootstrap** (`pnpm db:setup`) applying migrations 0000–0015.
3. **Live database integration suite** (`pnpm test:db` via `vitest.db.config.ts`):
   - In-database atomic functions (`recsy_reserve_query`, `recsy_settle_lease`, `recsy_apply_credit_delta`, `recsy_sweep_expired_leases`).
   - 40-way parallel concurrency and advisory locking (`pg_advisory_xact_lock`).
   - Anonymous-to-user graduation and anti-farming per-device account caps.
   - 5 invariant audit queries (wallet == ledger, free counters == open leases, credit/sub accounting).
   - Least-privilege `recsy_app` role restrictions (DDL prevention, schema isolation).

`SKIP_ENV_VALIDATION=true` only on the **`quality`** job so typecheck/tests/build
don't need secrets. The **`e2e`** job exports a minimal real `.env` superset
inline. `NEXT_PUBLIC_COMMIT_SHA` is injected from `github.sha` where applicable.

### Deployment

- **Vercel Hobby** — auto-deploys `main` to production, PR branches to
  preview URLs.
- **Migrations** are applied to production only by running the `db-migrate.yml`
  workflow by hand, so merged code must tolerate unapplied migrations.
- **Rollback** — Vercel's instant rollback for code; schema changes are
  forward-only (we don't rollback migrations in prod; we write compensating
  migrations).

### Environments

| Env           | DB                                                  | Purpose            |
| ------------- | --------------------------------------------------- | ------------------ |
| `development` | Supabase (dev schema or same DB)                    | Local work         |
| `preview`     | Same Supabase project                               | Vercel PR previews |
| `production`  | Same Supabase project (free tier, one project only) | Live site          |

We run one Supabase project in MVP. Will split when cost/complexity
justifies it.

### Scheduled automation (GitHub Actions)

Beyond `ci.yml`, production-adjacent cron jobs include the database-scheduled jobs in
[`drizzle/scheduler.sql`](../drizzle/scheduler.sql) (metering, billing reconcile, alerts, eval sampling; run it once
by hand), `data-maintenance.yml` (exchange rates and source audit dry runs) and:

- **`ingest-tiered.yml`** — daily 02:17 UTC: four parallel shards call `pnpm exec tsx scripts/ingest-auto.ts` with **`--tier all`** on `schedule` (manual dispatch may pass `--tier hot|warm|cold|all`). Tier priority (hot → warm → cold) remains inside `pickPhones`; the workflow no longer gates **cold** to Sundays only (that pattern starved cold-tier catalogs on weekdays).
- **`ingest-resume.yml`** — daily **03:20 UTC** (1h after tiered ingest): four shards, `pnpm ingest:auto --resume-failed` to retry quota failures, incomplete `last_ingest_status`, and empty-corpus phones. Manual `workflow_dispatch` with optional `limit`.
- **`scorecard-auto.yml`** — **daily 04:17 UTC** (shifted from 02:17 UTC to deconflict from `ingest-tiered.yml` and eliminate concurrent LLM quota exhaustion); `secrets-gate` then `pnpm exec tsx scripts/scorecard-auto.ts` (default **`--limit 20`**). Does **not** score the full catalog each run — see [§12 Automated batch scheduling](./context/12-aspect-scorecard.md#automated-batch-scheduling-scorecardauto). Optional `workflow_dispatch`: `limit`, `force`.
- **`catalog-refresh.yml`** — Mondays **01:17 UTC** lightweight open-source discovery/OEM enrichment, plus first day of month **01:47 UTC** full refresh with MobileAPI when `MOBILEAPI_API_KEY` exists. Scheduled runs continue with open sources when the optional MobileAPI secret is absent; Wikipedia/GSMArena spec enrichment and spec embeddings run only when Gemini is configured and leave quota-exhausted rows pending for the next run.
- **`creator-watch.yml`**, **`ingest.yml`** (manual), **`ingest-on-new-phone.yml`** — per ADR 0014 / operator docs.

### Optional Airflow control plane

`orchestration/airflow/` provides a local/demo Airflow stack with DAGs for:

- `recsy_catalog_refresh`
- `recsy_creator_watch`
- `recsy_ingest_tiered`
- `recsy_ingest_resume`
- `recsy_ingest_phone`
- `recsy_scorecard_auto`
- `recsy_reports`
- `recsy_production_bootstrap`

The DAGs have `schedule=None` so they cannot silently duplicate the existing
GitHub cron jobs. In `local` mode they execute the same package scripts the
operator already uses. In `github_dispatch` mode they trigger the existing
workflow files with `workflow_dispatch`. This keeps the free-tier GitHub runner
model intact while giving demos and manual operations a visual orchestration
surface. See [ADR 0018](./adr/0018-optional-airflow-orchestration.md).

**DB migrations locally:** `pnpm db:migrate` / `db:generate` / `db:studio` load
`DATABASE_URL` from `.env.local` via `node --env-file=.env.local` and a
fallback reader in `drizzle.config.ts` (plain `drizzle-kit migrate` without env
used to fail with an empty URL).

## 21. Glossary

- **Aspect** — one of the 7 canonical evaluation axes (camera, battery,
  performance, display, build, software, value). Data-driven via
  `aspect_definitions`.
- **Chunk** — a retrievable segment of a source (transcript slice, Reddit
  comment, article paragraph). Has its own embedding.
- **Source** — one ingested artefact (a video, a thread, an article).
  Produces N chunks.
- **Consensus** — the aggregated opinion across sources for a given phone ×
  aspect. Expressed as `(score, confidence, supporting_quotes,
dissenting_quotes)`.
- **Scorecard** — the full 7-aspect consensus snapshot for a phone,
  rendered on its page.
- **RRF** — Reciprocal Rank Fusion. Merges ranked lists from different
  retrievers (vector + FTS) without score normalisation.
- **MMR** — Maximal Marginal Relevance. Reranks to trade relevance for
  diversity.
- **HyDE** — Hypothetical Document Embedding. Generate a pseudo-answer and
  embed _that_ to improve recall on short queries.
- **MCP-style adapter** — a `SourceAdapter` class implementing the standard
  discover/fingerprint/fetch/chunk protocol. Name riffs on Anthropic's
  Model Context Protocol without claiming full compatibility.

## 24. Development & Documentation Rules

> These rules are mandatory for every human or AI agent contributing to RECSY v2. They exist so that the codebase, documentation, and tests remain internally consistent and collectively trustworthy as the project grows.

### 24.1 Documentation-first

Every feature, decision, or significant fix must be reflected in documentation **in the same PR** as the code change. A PR edits **only the file whose facts it changed**; it does not have to touch every section (the old "edit §6, §22, §23 and §25 in every PR" rule is retired, WP-51).

| Document                                      | What to update                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/CURRENT_STATE.md`                       | Only when current truth changes: an invariant, a command, the stack, or the section map. Keep it under about 15k tokens.                       |
| `docs/context/NN-*.md` (area docs)            | The area doc that owns the facts you changed (feature status in `06-feature-inventory.md`, schema in `09-data-model.md`, and so on).           |
| `docs/context/logs/change-log-<year>-Q<n>.md` | Append a new entry at the top of the current quarter's file. Never edit past entries. Create the next quarter's file when the quarter changes. |
| `docs/context/logs/issues-<year>-Q<n>.md`     | Append an entry when something broke. The pre-2026-12 log is frozen in `issues-log-archive-2026-12.md`.                                        |
| `docs/context/25-pending-tasks.md`            | Only if you defer work.                                                                                                                        |
| `docs/RECSY_V2_PROJECT_GUIDE.md`              | Routes table, `src/` structure, reading order, phase snapshot, if any of these change.                                                         |
| ADR (`docs/adr/*.md`)                         | Write a new ADR for every non-obvious technical decision; superseded ADRs must say so with a forward link.                                     |
| Subsystem README                              | Operating notes, status, and command references in `docs/{ingest,retrieval,scorecard,recommender,deployment,browse,compare,eval}/README.md`.   |
| Implementation plan                           | If a task has an implementation plan, flip its status marker and cross-link the ADR once accepted.                                             |

A status flag lives in one place, the area doc that owns it. Other documents link to it instead of copying it. A feature cannot be "shipped" in one doc and "planned" in another.

Any number that describes measured behaviour (accuracy, latency, cost, pass rate) needs a `[run:<runId>]` reference to a record in `eval-runs/`, see `docs/eval/README.md` and `pnpm check:metrics`. Historical figures that were retracted live in `docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md` and must not be trusted.

### 24.2 ADR coverage

Every non-obvious technical decision gets an ADR. Criteria for "non-obvious":

- Changes an external contract (API shape, DB schema, auth model)
- Selects one of several viable approaches (e.g. hybrid vs. sparse-only retrieval)
- Accepts a limitation that will surprise a new engineer
- Reverses or supersedes a prior ADR

Superseded ADRs must link forward: `**Status: Superseded by [ADR NNNN](./NNNN-…).**` at the top of the status block.

### 24.3 File-header comments

Every `.ts` / `.tsx` file must open with a `/** … */` JSDoc block that states:

1. **Purpose** — one sentence: what this file does and why it exists.
2. **Contents** — key exports or components in the file.
3. **Implementation notes** — non-obvious design choices (skip for trivial files).
4. **Used by** — which callers depend on this file.

Model the template on `src/app/api/health/route.ts` and `src/services/llm/gemini.ts`.

### 24.4 Tests

| Rule                 | Detail                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------- |
| Every new module     | ships with at least one `*.test.ts` covering the happy path                               |
| Bug fixes            | ship with a regression test that would have caught the bug                                |
| Coverage target      | 80 % statement coverage on `src/services/`                                                |
| Test environment     | Vitest, Node env; use `vi.mock` / `vi.useFakeTimers` — never live DB or LLM in unit tests |
| High-value test list | see §25 for modules that are missing tests                                                |
| E2E                  | Playwright specs in `e2e/`; gate on `pnpm build` succeeding                               |

### 24.5 Logging

- Every service module uses a **request-scoped `pino` logger** obtained from `src/services/logger/index.ts`.
- Bind context fields at child creation: `traceId`, `route`, plus domain bindings as appropriate (`phoneSlug`, `sessionId`, `adapter`, `aspect`, `tier`).
- No `console.log` in production code (ESLint rule enforced).
- Log levels: `trace` for per-chunk detail, `debug` for per-request paths, `info` for per-operation outcomes, `warn` for recoverable anomalies, `error` for failures.
- Never log raw PII (IP addresses, user input verbatim), service keys, or full DB row objects.

### 24.6 Commit conventions

[Conventional Commits](https://www.conventionalcommits.org/) enforced by `commitlint` on `commit-msg`. Valid scopes are listed in `commitlint.config.mjs`. Examples:

```
feat(recommend): add multi-turn preference merging
fix(ingest): handle empty YouTube transcript body gracefully
docs(adr): add ADR 0017 ingestion resumability
test(rate-limit): add window-rollover regression test
```

Breaking changes use `!` suffix: `feat(db)!: add ingest_runs table`.

### 24.7 Environment hygiene

- Never read `process.env.*` outside `src/env.ts`, scripts, or Next.js config files. ESLint enforces `no-process-env` on `src/**`.
- All required secrets are listed in `.env.example` with placeholder values and a comment explaining each.
- `pnpm db:smoke` must pass after every migration.

### 24.8 Security

| Rule                              | Rationale                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| RLS default-deny preserved        | Every `SELECT` on user-visible tables must have an explicit `USING` clause; never grant broad access via migration |
| No raw IPs or PII in client code  | IP hashing happens server-side in `src/lib/request-ip.ts` + `src/services/rate-limit/ip-hash.ts`                   |
| No service keys in client bundles | Only `NEXT_PUBLIC_*` vars are safe for the client; everything else lives in `src/env.ts` server-only               |
| CSP / security headers            | Managed by `next.config.ts`; do not modify without an ADR                                                          |
| ASCII headers only                | Non-ASCII characters in HTTP headers cause silent failures (see Phase 2 em-dash bug in §23)                        |

### 24.9 Migration discipline

- Forward-only: never drop a column or table in a `drizzle generate` migration without a separate, reviewed "destructive" migration file.
- Every index creation uses `IF NOT EXISTS` so re-running `db:setup` is always safe.
- After generating a migration, run `pnpm db:smoke` before committing.
- RLS policies follow the pattern in `drizzle/rls.sql`; no inline policy SQL in migrations.
