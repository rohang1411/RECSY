<!-- not-a-metric:file (quotes retracted figures, external studies and owner-reported limits; every measured figure carries its source; see scripts/check-metric-provenance.ts) -->

# RECSY v3: Project Context and Knowledge-Transfer Document

> | Field            | Value                                                                                                                                                                                                                               |
> | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | Version          | 3.0.0                                                                                                                                                                                                                               |
> | Date             | 2026-12-12                                                                                                                                                                                                                          |
> | Verified against | `master` at `7983b37` (merge of PR #133)                                                                                                                                                                                            |
> | Replaces         | Nothing. It sits beside `docs/RECSY_V2_PROJECT_CONTEXT.md` (now an index stub) and the full v2 copies in the project folder                                                                                                         |
> | Written for      | Rohan, to update the resume and behavioral stories, and for any future engineer or agent who needs the real history                                                                                                                 |
> | Method           | Read `docs/CURRENT_STATE.md`, `AGENTS.md`, `docs/eval/README.md`, Report 07, Plan 35, the git log and the merged PRs; ran the checks                                                                                                |
> | Evidence tags    | **(verified)** checked in the repo or by a command in this session. **(owner-reported)** told to a session, not checkable from here. **(historical)** copied from an older doc, not re-run. **(not verified)** could not be checked |

## 0. How to read this document

**What v3 is.** v2 was one living file of roughly 430 to 480 KB (the two copies in the project folder differ in size) that mixed
architecture, history, plans and results. Part of it, section 17, reported quality numbers that nobody had measured. v3 keeps the
same section order and numbering as v2 (sections 1 to 33) so the two can be compared side by side, adds the sections v2 lacked
(34 to 38), and states plainly what is measured and what is not.

**Where the sections that matter most are.**

| You want to know                                        | Go to                                        |
| ------------------------------------------------------- | -------------------------------------------- |
| Where RECSY stands today, in one page                   | Section 1                                    |
| Every mistake in v2 and what happened to it             | Section 34 (register), summary in section 17 |
| Which numbers are real and which do not exist yet       | Section 36 (ledger)                          |
| What was built in Plan 35, work package by work package | Section 35 (ledger)                          |
| What to say on a resume and what not to                 | Section 37                                   |
| How v2 sections map to v3 sections                      | Section 38                                   |
| How to get the first real baselines                     | Section 20.3                                 |

**The one rule behind this whole document.** No number appears as a RECSY result unless a command produced it. The figures that
v2 reported and that were later shown to be fabricated appear in section 17.2 and only there, labelled retracted. Section 36 lists
what has been measured, with its source, and what has not.

**Maintenance.** Facts live in the area docs listed in `docs/CURRENT_STATE.md`. This file is a dated snapshot for orientation and
comparison. When the code and this file disagree, trust the code and update the owning doc (AGENTS.md rule 15).

---

## 1. Executive Summary

**What RECSY is.** A web app that recommends smartphones and answers phone questions with cited evidence. A user describes what
they want, an LLM turns it into structured requirements, a ranker picks three phones, and each phone page has a seven-aspect
scorecard and a Q&A that cites the review passages (YouTube, Reddit, articles) it used. Stack: Next.js 16, TypeScript, Drizzle on
Supabase Postgres with pgvector, Gemini through a model gateway, Vitest, Playwright, pnpm. It runs on free tiers (verified in
`CURRENT_STATE.md` and the owner's decision D2, section 20.1).

**Where it stands on 2026-12-12 (verified).**

- **Product and platform are built.** Hybrid retrieval, cited Q&A with true token streaming, recommender with multi-turn sessions,
  aspect scorecards, multi-source ingestion, multi-user quotas and metering, Stripe in test mode, an internal command center,
  citation tracing, and a catalog discovery pipeline. These came from Plans 20 to 34 (section 19).
- **The evaluation story was rebuilt.** An audit on 2026-12-02 found that the quality numbers in v2 were fabricated by code. Plan 35
  removed them and built a real evaluation toolkit. Work packages WP-01 to WP-15, WP-20 to WP-27 and WP-30 to WP-32 are merged
  (PRs #99 to #133, section 35).
- **The toolkit has not produced results yet.** The real harnesses are built and unit-tested offline, but they need a database, the
  Gemini, Groq and NVIDIA keys, and the owner's labelling time. As of this writing `eval-runs/` holds only its README, so the repo
  contains **no measured retrieval, answer, recommender or scorecard result** (verified). Section 20.3 lists the steps to get them.
- **Checks pass.** On `7983b37`: `pnpm test` 273 files and 1,912 tests passed, `pnpm typecheck` passed, `pnpm lint` passed,
  `pnpm check:metrics` passed for the lines this branch adds (verified this session).

**The honest one-line summary.** RECSY is a well-engineered application whose evaluation infrastructure is now honest and complete
but unrun. The engineering is real. The quality claims are not yet earned.

**v2 vs v3 in one table.**

| Topic               | v2 said or did                         | v3 says (verified unless noted)                                                          |
| ------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------- |
| Retrieval quality   | Recall@8 0.744 to 0.885 (retracted)    | Not measured. Harness `eval:retrieval:v3` exists; no labelled run yet                    |
| Hallucination       | 14% to 0% (retracted)                  | Not measured. Answer harness and judge exist; judge unvalidated                          |
| Ranking quality     | nDCG@3 +21% (retracted)                | Not measured. `eval:recommender rank` exists; no run                                     |
| CI "retrieval gate" | Passed on formulas over loop indices   | Deleted. A local paired-bootstrap gate replaces it, run by the owner (no CI minutes, D7) |
| Simulation Studio   | Always passed, never called the system | Calls the real streaming Q&A and grades what it observed                                 |
| Eval labels         | None; 156 keyword queries              | Tooling for graded labels, private store, seed queries authored; labels not produced yet |
| Docs                | One 430 to 480 KB file                 | Split into `CURRENT_STATE.md` plus area docs; `AGENTS.md` is 98 lines                    |

---

## 2. Origin Story

Unchanged from v2 (see `docs/CURRENT_STATE.md` section 2). RECSY began in 2020 as an undergraduate Flutter app: 6 to 8
preference questions, a Keras model exported to TensorFlow Lite, and a hand-curated CSV of about 100 phones. The 2026 rewrite
(v2) replaced the model with LLMs and the CSV with a corpus of source-backed passages. The 2020 files live in `legacy/`.

What v3 adds to the story: the project's main lesson is about evaluation. The system was built quickly and well, then described
with numbers it had not earned. Finding that, removing it, and building the machinery to prevent it is the most reusable part of
the work (sections 17, 34 and 37).

---

## 3. Product Vision and Positioning

Unchanged from v2. "Ask what matters. Get the phone that actually fits you, grounded in real reviews, with receipts." Top three
picks with trade-offs, a receipt (citation) for each claim, and plain-English Q&A on each phone page. Non-goals: used-phone
marketplace, price tracker, forum, beating GSMArena at specs (it cites them instead).

---

## 4. Honest Defensibility Statement

Unchanged in substance, sharper in v3. General assistants already do phone shopping (Report 07 section 3 cites Amazon Rufus,
ChatGPT shopping research, Google AI Mode; adoption figures there are from the cited press reports, not from RECSY). RECSY is a
**portfolio and learning project**: its value is the engineering, and, after Plan 35, an evaluation method that can be inspected.
The audit's recommendation, which the owner adopted by deciding D1(c), is to **not take payments until Phase 1 evidence exists**
(section 20.1). The one durable differentiator named in v2 is citation fidelity, which is exactly the property Plan 35 set out to
measure rather than assert.

---

## 5. Target Users and Use Cases

Unchanged from v2 (personas: overwhelmed buyer, skeptical researcher, browser, reviewers of the internal dashboard). v3 adds the
honest fit table from Report 07 section 2: strongest as a portfolio and teaching reference for production RAG on a small corpus;
medium for grounded phone Q&A (limited by about 50 chunks per phone); weak as a consumer product against incumbents. The corpus
figure comes from the project's own Report 05 (4,088 chunks, 74 to 91 active phones; **historical**).

---

## 6. Feature Inventory

Detail: `docs/context/06-feature-inventory.md`. Summary of what exists (verified from routes, scripts and PR titles):

- **Public:** landing chat recommender, `/p/[slug]` phone page with scorecard and cited Q&A, `/browse`, `/compare`, account,
  pricing, recommendation session history (owner-only `/recommend/[id]`).
- **Platform:** Google and email-OTP auth, guest-to-account graduation, device identity, quotas with atomic SQL leases, Stripe
  checkout, portal and webhooks (test mode), GDPR export and delayed deletion.
- **Internal:** command center, pipeline observatory, eval portal and Simulation Studio, LLM performance panel (new in WP-31).
- **Operations:** catalog discovery and promotion, multi-source ingestion with resume and retry, aspect scorecard cron, 18
  GitHub Actions workflow files (verified by count).
- **Agent surface:** a stdio MCP server speaking protocol `2024-11-05` (`src/services/mcp/server.ts:334`), which is old. WP-41
  (remote MCP on the current spec) is not started.

**Still missing, verified in v3:** no code writes to `recommendation_feedback`, so no user feedback is collected (N-10); public
sharing is not implemented, `recommendation_shares` is only ever deleted from (N-11).

---

## 7. System Architecture

Unchanged shape. Ingestion (YouTube, Reddit, articles through MCP-style adapters) feeds a chunker and the Gemini embedder
(`gemini-embedding-001`, 768 dimensions) into Postgres with pgvector and `pg_trgm`. A scorecard agent scores seven aspects. The
recommender extracts requirements, merges them across turns, filters, ranks and returns three picks. The Next.js app on Vercel
serves `/api/ask` and `/api/recommend` through an admission layer, atomic quota leases and use cases.

**Changed since v2 (verified):**

- `/api/ask` streams model tokens as they arrive (Plan 26 WP-06). `CURRENT_STATE.md` section 10 still says "Not token-true
  streaming" and describes a blocking call. That text is stale. `answer-stream.ts` is the production path (AGENTS.md).
- One gateway only: `ModelGatewayProvider` in `src/services/llm/gateway/`. The unused second gateway `model-gateway.ts` was deleted
  in WP-30 (PR #131).
- Every gateway call opens an OpenTelemetry GenAI span and records first-token time and list-price cost (PR #132).
- Chunk IDs are content-addressed and stable across re-ingest (PR #102, migration 0021, **not applied to any database**).
- A private local eval store (`EVAL_PRIVATE_DIR`) sits outside the repo (PR #105, section 17.5).

---

## 8. Tech Stack

Unchanged from v2 except as noted. Next.js 16.2, React 19.2, TypeScript 5.9 strict, Tailwind 4.2, Drizzle 0.45, Supabase Postgres
17.6 with pgvector, `postgres` driver with `prepare: false` for the pooler, Zod 4, pino, Vitest 4.1, Playwright, pnpm 10
(versions from `CURRENT_STATE.md` and this session's install, `pnpm` 10.33.0). Models: Gemini `gemini-3-flash-preview` is still
the default balanced model; Groq and NVIDIA NIM are fallback and judge providers. Stale in `CURRENT_STATE.md` section 8: the
"Deep Reasoning" row names `gemini-2.5-pro`, which Google lists as deprecated (section 14).

---

## 9. Data Model

Detail: `docs/context/09-data-model.md`. Migrations 0000 to 0023 (24 SQL files, all tracked in `_journal.json`, verified by
`pnpm lint`). New since v2:

| Migration | Adds                                                                             | Applied to a database?            |
| --------- | -------------------------------------------------------------------------------- | --------------------------------- |
| 0021      | Stable, content-addressed chunk IDs (WP-05)                                      | **No** (owner step, section 20.3) |
| 0022      | Clean chunk text: raw excerpt in `chunks.text`, preamble kept separately (WP-20) | **No**                            |
| 0023      | `scorer_model` and `prompt_hash` on `aspects` and `scorecard_runs` (WP-25)       | **No**                            |

(Application status is from project memory and the PR notes; **owner-reported**.)

---

## 10. Retrieval and Chat Q&A Pipeline

Pipeline (verified in `CURRENT_STATE.md` and the eval README): Zod validation, rate limit, hybrid retrieval (vector plus FTS,
weighted RRF, MMR, source-coverage clamp), a CRAG-style abstention gate, Gemini generation with `[c:<uuid>]` citation tags, a
citation guard, and a consistency check on cited sentences.

**What changed in Plan 35 (all merged, all off or unmeasured unless stated):**

| Change                                                                                                               | PR / WP     | State                                                                                     |
| -------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| Numeric check compares values and units, not substrings ("99" no longer matches "999"; "5,000 mAh" equals "5000mAh") | #103, WP-23 | Live                                                                                      |
| "NLI gate" renamed `consistency-check.ts`; stored field names kept; streaming path now marks unverified sentences    | #126, WP-23 | Live. It is word overlap plus numbers, not entailment                                     |
| Optional LLM support check per cited sentence                                                                        | #126, WP-23 | Off (`ANSWER_SUPPORT_CHECK`); accuracy unassessed                                         |
| Preamble no longer pollutes `chunks.text`, prompts, citation excerpts or the numeric check                           | #123, WP-20 | Code merged; needs migration 0022 and `pnpm ingest:reembed`                               |
| FTS salient-term OR query with `ts_rank_cd`                                                                          | #124, WP-21 | Behind `RETRIEVAL_FTS_REWRITE`, off. Turn on only if the labelled A/B shows a gain        |
| Offline fusion grid and calibrated abstention model fitting                                                          | #125, WP-22 | Tools only. No model fitted. The old rule (`maxSim >= 0.72 or ftsHits > 0`) still decides |
| LLM reranker keep-or-delete rule                                                                                     | #127, WP-24 | Reranker still off by default; decision not run                                           |
| Sources: spec-conflict flags, quarantine, sponsorship, injection and article-date handling                           | #130, WP-27 | Code merged; `pnpm sources:audit` dry runs are owner steps                                |

**The path-divergence finding (verified, now fixed).** Production streamed answers through `runPhoneQnaStream`, where a rejected
citation had already been shown to the user. The eval runner, `eval-quality`, the Simulation Studio and the MCP server used the
buffered `runPhoneQna`, which strips rejected tags, so they looked better than what users saw (N-09). PR #118 scores the streaming
path, PR #119 pins the difference in `answer-parity.test.ts`, and PR #126 added `runPhoneQnaCollected` so offline callers use the
stream. **Not yet verified:** that every caller was moved; the eval README says the simulation runner and `eval:answers` use the
stream and `rag-runner`, `eval-quality` and MCP use `runPhoneQnaCollected`.

---

## 11. Recommender Pipeline

Pipeline unchanged in shape: LLM extraction of `UserRequirements`, deterministic merge with earlier turns
(`requirements-merge.ts`), hard filters (budget, form factor, platform, must-haves, deal-breakers), weighted aspect score with
shrinkage toward 5.0, optional spec-embedding bonus, brand-diverse top three. Facts as of v3 (verified):

- **Unknown is no longer absent (WP-26, PR #129).** `featureStatus` returns yes, no or unknown for 11 features. Only `no`
  excludes. Unknown keeps the phone, halves the must-have credit, and the card shows "Couldn't confirm: <feature>". Deal-breakers
  are typed for the same 11 features. Platform and unrecognized deal-breakers still use substring matching on the phone's text, and
  that remaining check can be wrong in either direction.
- **GSMArena specs** are read by fixed rules from the page's `[data-spec]` rows; the LLM fills the rest and may no longer write 0
  for a wattage the page does not state. The row keys are **not verified** against a live page.
- **Exchange rates** come from the `exchange_rates` table when rows are under a week old (`pnpm catalog:rates`, needs a daily
  schedule, WP-35).
- **Shrinkage** (`c * raw + (1 - c) * 5`) is a heuristic with fixed constants, not empirical Bayes as v2 called it. Its `c` is the
  LLM's self-reported confidence.
- **Still open:** a dead relaxation branch (`allowRelaxation`, `match.ts:743`, used only in tests; WP-34 not started), and the
  extension of the feature matrix, which the plan deliberately defers until real user requests exist.

---

## 12. Aspect Scorecard Agent

Detail: `docs/context/12-aspect-scorecard.md`. Each phone and aspect gets one absolute 0 to 10 judgment from a single structured
LLM call over that phone's passages, with the model's own confidence. **It has never been validated** (B6, verified: no run
record exists).

Plan 35 added: a validity harness (`pnpm eval:scorecard sample|repeat|report`, PR #121) that measures test-retest noise, how often
same-price-segment phone pairs flip order, and agreement with catalog anchors (battery capacity, peak brightness, charging
power); and a fingerprint that now includes the model and a prompt hash (PR #128, migration 0023) so a model change re-scores
the catalog (expect one full re-score at free-tier pace after deploy). The Bradley-Terry pairwise scorecard is **not built** by
design: it starts only if the validity report shows more than 20% flips or an anchor Spearman below 0.5.

---

## 13. Ingestion Pipeline

Detail: `docs/context/13-ingestion-pipeline.md`. Adapters for YouTube, Reddit public JSON and articles; LLM curator and
disambiguator agents; chunking at about 400 tokens with overlap; Gemini embeddings. New since v2 (verified): content-addressed
chunk IDs (PR #102); raw excerpt stored separately from the embedded preamble (PR #123); article publication dates read from
JSON-LD, meta tags and `<time>`, and sponsored, affiliate and model-addressing sources flagged (PR #130). Report 05 found 80.8% of
sources had no `published_at` (**historical**), which made temporal weighting mostly inert; whether the date reader fixed that is
**not measured** (run `pnpm sources:audit dates`).

---

## 14. LLM Infrastructure

Detail: `docs/context/14-llm-infrastructure.md`. After WP-30 (PR #131, verified in `docs/eval/README.md`):

- One router. Task classes are declared at the call site (`taskClass` in `usageContext`, enforced by the type checker). Before, the
  class was guessed from substrings in log labels, so renaming a label could silently change the model that answered.
- Model ids come from configuration (`LLM_BALANCED_MODEL`, `LLM_REASONING_MODEL`). `LLM_ALLOW_PREVIEW_MODELS=false` removes
  preview ids. A snapshot test makes route changes visible.
- **Still true:** the default balanced model is `gemini-3-flash-preview`, because it is the one whose free-tier limit was measured;
  `LLM_REASONING_MODEL` defaults to `gemini-2.5-pro`, listed as deprecated; the `fast` pool starts with `llama-3.1-8b-instant`, so
  requirement extraction runs on it first, and no run compares that with Gemini. `thinkingBudget: 0` on structured extraction is a
  rule (AGENTS.md 11); the token and latency saving v2 claimed for it is retracted and not measured.
- Observability (PR #132): GenAI spans, first-token time and list-price cost per call, shown in the command center. The price
  table values come from Plan 25 and were **not re-checked**. Spans need `@vercel/otel` and a deploy to reach a backend (not done).

---

## 15. Design System

Unchanged from v2: hex tokens in `src/styles/theme.css`, forced dark, burnt-orange accent, sharp corners, Inter, Hanken Grotesk
and JetBrains Mono. v2's text claimed OKLCH tokens and a light theme; the code does neither (corrected 2026-10-21).

---

## 16. Observability, Ops and Security

Structured pino logging, request trace IDs, `Server-Timing`, optional Sentry, RLS default-deny, least-privilege DB role, CSP in
report-only, hashed IPs, service-role key confined to one file. The 2026-12-02 audit sampled the code and found no security issue
(verified claim in Report 07, section 5.5; a sample, not a penetration test). New in Plan 35: GenAI spans and cost per call
(WP-31) and a real HTTP load tool (WP-32, section 17). Not done: backups and restore (WP-36), schedulers that actually run
(WP-35, section 34 item Q19).

---

## 17. Testing and Evaluation Strategy

This is the section v2 got most wrong. It is long on purpose.

### 17.1 What v2 reported

v2's section 17 contained a subsection titled "Production-Grade Empirical Verification" with five headline results and a "CI gate".
It was written to impress, in a portfolio. A reader who opened the generating code would see the problem in under a minute.

### 17.2 The retracted figures (do not quote, do not use as baselines)

> **Every figure in this table is fabricated or unmeasured.** It is kept only so the history is intact. The verbatim original text
> is in `docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md`; the generating code is recoverable with
> `git show b3b46a5:<path>` or from commits `89a7b78` and `d00e138`.

| Retracted claim in v2                                 | Where the number really came from (verified in Report 07 and in `git show 3a44d08 --stat`)                                               |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Recall@8 0.885, p99 latency, "CI retrieval gate"      | `scripts/ci-retrieval-gate.ts`: hit = `i % 50 < 44`, latency = `1.2 + (i % 7) * 2.1 + ...`. No database or retriever was called          |
| Dense 0.744 vs hybrid 0.885, p = 1e-4                 | `scripts/eval-rag-tuning.ts`: hits `i % 50 < 37`, `i % 20 < 13`, `i % 50 < 44`; the significance test ran on those vectors               |
| Hallucination 14% to 0%                               | `hallucination-guard.test.ts` built 100 synthetic cases; `hallucination-guard-runner.ts` skipped cases flagged `hasValidEvidence: false` |
| nDCG@3 +21% from confidence weighting                 | `confidence-ranking.test.ts` hard-coded the score vectors `[0.805, 0.862, 0.712]` and `[1.0, 0.959, 0.916]`, then asserted the lift      |
| 74% vs 100% constraint retention, 50% fewer clarifies | `dialogue-retention.test.ts`: `const rawMemoryRetentionRate = 0.74;` followed by `expect(...).toBe(0.74)`                                |
| 5,780 reasoning tokens, 32.4 s to 0.8 s               | `thinking-budget.test.ts` constants; no run artifact existed                                                                             |
| Sub-50 ms retrieval, 1.59 ms DB time                  | `retrieval-latency.test.ts` asserted on a hand-written `mockTelemetry` object                                                            |
| Ablation tables in the internal eval API and UI       | `ablation-runner.ts` (commit `d00e138`, 2026-11-24) returned constants and loop-index formulas to the portal                             |
| Simulation Studio "passes" for Q&A                    | `simulation-runner.ts` returned a templated answer built from the fixture's own reference facts and `diffStatus = 'pass'` every time     |

Most of the code arrived in one commit, `89a7b78` (2026-10-15, 3,803 inserted lines, "implement multi-provider gateway and golden
benchmark CI gate"). The CI job was labelled "Dockerized pgvector retrieval CI gate (150+ queries, Recall@8 >= 0.88, sub-50ms SLA)",
so every green run appeared to certify a number nothing measured. v2's own eval guide (`docs/eval/README.md`, 2026-10-06) was
honest and contradicted section 17: it said the fixtures were unadjudicated and that a five-case live probe returned zero FTS hits
in every case. Report 01 (2026-10-03) had already flagged inflated metrics, and new fabricated ones were added after it. That
recurrence is why the fix includes a mechanism, not just deletions.

### 17.3 How it was found and fixed

- **Found:** the full audit on 2026-12-02 (`docs/Reports/07_RECSY_AUDIT_REPORT_2026-12-02.md`, v1.1 corrected 2026-12-04). A second
  review in Plan 35 v2 found the fakes were already shipped in the internal portal, not only planned (N-01, N-02).
- **Fixed in PR #99 (WP-01), commit `3a44d08`:** deleted the fake CI gate, the tuning script, the ablation runner, its API route,
  the hallucination runner and test, and the CI step; rewrote the constant-asserting tests as behavior tests
  (`confidence-ranking.test.ts` now asserts that a low-confidence high score ranks below a well-evidenced slightly lower score,
  with no lift figure); rewrote the Simulation Studio Q&A path to call the real `runPhoneQnaStream` and grade what it observed.
  The diff removed 1,751 lines and added 398 (verified from `git show --stat`). Retractions were marked in place and the originals
  preserved in Report 08 (commit `9de8cd5`, part of PR #99).
- **Prevented in PR #100 (WP-04):** `pnpm check:metrics` (`scripts/check-metric-provenance.ts`), run in CI on added lines. A line in
  docs or UI that states a measurement needs `[run:<runId>]` pointing to a valid `eval-runs/<runId>.json`. Code may not generate hits
  from loop indices or assign a numeric literal to `primaryMetricValue` outside tests. AGENTS.md rule 1 says the same to agents (PR #104).
- **Owner decision D3 (2026-12-05):** quiet removal, no public correction note. The record is Report 07, Report 08 and this file.
- **Residual (verified this session):** `pnpm check:metrics --all` reports 915 problems across the repo. Many are false positives
  such as CSS durations; none was triaged. Earlier project notes recorded 2,068, so the count fell, but this is a different run and
  the two are not directly comparable.

### 17.4 The real evaluation toolkit (all merged, none run on real data yet)

| Command                                            | Measures                                                                                                   | PR(s)        |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------ |
| `pnpm eval:quota`                                  | Free-tier request limits per provider key                                                                  | #107, #108   |
| `pnpm eval:gold ...`                               | Builds the labelled dataset: pool candidates, LLM-judge grades 0 to 3, human adjudication, build `gold-v3` | #109 to #116 |
| `pnpm eval:retrieval:v3 run/compare`               | Recall, nDCG, MRR, judged@8 on graded labels; paired-bootstrap regression gate run locally                 | #117, #127   |
| `pnpm eval:answers generate/judge/validate/report` | Abstention, phantom citations, numeric support, citation precision and recall on the streaming path        | #118, #119   |
| `pnpm eval:recommender extract/rank`               | Slot accuracy of requirement extraction; ranker constraint violations and wrongly excluded phones          | #120, #129   |
| `pnpm eval:scorecard sample/repeat/report`         | Test-retest noise, same-segment flips, anchor Spearman, confidence calibration                             | #121         |
| `pnpm eval:simulator generate/report`              | Multi-turn user simulator with leakage controls (Groq or NIM simulator, Gemini system under test)          | #122         |
| `pnpm eval:tuning collect/grid/abstain`            | Offline fusion grid and calibrated abstention fit                                                          | #125         |
| `pnpm load:ask`                                    | Real HTTP `POST /api/ask` load against a preview, first-token and total time, error rate, SLO verdict      | #133         |
| `pnpm eval:store`                                  | Private store init, verify, commit, budget                                                                 | #105, #106   |

Design rules shared by all of them: graded relevance (0 to 3), intervals on every proportion (Wilson) or metric (seeded
bootstrap), a split into dev and test with `--final` guarding the test split, resumable runs, pacing under free-tier limits,
`CallBudget` ledger for judge calls, and a run record (`eval-runs/<runId>.json`) with the schema checked by `check:metrics`. Run
records have no free-text fields, so query and answer text cannot reach the public repo.

### 17.5 Private eval store (D7 design)

The repo is public (verified with `gh api`: `"visibility": "public"`), so a held-out test split, real queries or corpus snapshots
committed here would be published. The owner has no spare GitHub Actions minutes, so a private repository was rejected too.
Final design (2026-12-09):

- `EVAL_PRIVATE_DIR` points to a folder **outside** the repo. `pnpm eval:store init` makes a local git repo with no remote.
- A dataset version is written once with a `MANIFEST.json` (file hashes, dataset hash, model ids, prompt hashes, seed, split) and
  cannot be overwritten. Run configs are content-addressed. `verify` re-hashes; `commit` snapshots. The owner backs it up.
- Per-run raw data (answers, passages, per-unit scores) lives under `$EVAL_PRIVATE_DIR/work/wp10|wp11|wp12|wp13/...`. Only counts
  and intervals go to `eval-runs/`.
- `CallBudget` pools: `nightly` about 5,000 judge calls a month, `wp10-oneoff` about 20,000, enforced in code with an optional
  daily cap (D6). Code: `src/services/eval/private-store/`. Query embeddings are cached in the store.
- No CI job, no deploy key. The regression gate runs on the owner's machine.

### 17.6 Gold dataset (WP-10) state

- Seed queries: 306 Q&A, 155 extraction and 75 recommendation queries, plus extraction and recommendation gold files. They were
  **authored by Claude** from the current catalog and feature matrix, not collected from users (verified by counting
  `/mnt/project-files/wp10/queries.jsonl`: 536 lines; per-task counts 306, 155, 75). The composition and leakage checks passed when
  they were written (project memory, **owner-reported**). They cannot say what real users ask, which is why the plan defers
  extending the feature matrix.
- Labels: pooled candidates are graded 0 to 3 by two judges from different families than the Gemini generator (Groq
  `openai/gpt-oss-120b` and NVIDIA `nvidia/nemotron-3-ultra-550b-a55b`). The owner adjudicates 20 to 25% of items (D4), at least
  half random and the rest where the judges disagree. A judge is trusted only above weighted kappa 0.6 against the owner's grades.
- **Status: no labels exist.** `pool` and `label` have not been confirmed to have run. I could not inspect the owner's private
  folder (**not verified**), but `eval-runs/` on master is empty, so no run record has been committed.

### 17.7 What the older, authored fixtures still are

The 30 recommendation personas, 20 answerable and 10 unanswerable Q&A cases, and 15 multi-turn trajectories in `fixtures/eval/` are
authored and unadjudicated. The ranking labels were derived from the ranker's own scoring signals, so they measure agreement with
the ranker, not shopper relevance. `golden-retrieval-150.json` has 156 keyword queries and no chunk labels, so Recall@8 cannot be
computed from it. The 2026-10-06 run recorded 5 of 30 on the authored ranker fixture after a stricter verified-feature gate
(**historical**); the v3 "before and after" for WP-26 (`eval:recommender rank`) has not been run.

---

## 18. CI/CD and Deployment

Detail: `CURRENT_STATE.md` section 18, `docs/context/33-github-actions-pipelines.md`. Facts (verified or cited):

- The fake retrieval gate was removed from `ci.yml` (PR #99). The remaining `retrieval-eval` job (optional, not required for merge) needs a Gemini secret and a one-chunk
  fixture (`ci:retrieval-fixture`); it checks that retrieval returns chunks, not quality.
- `check:metrics` runs in CI (PR #100; `ci.yml` line 47). Commitlint rejects unknown scopes (`eval` is not allowed; use `chore(docs)`, `chat`, `ingest`,
  `ci`, `docs`).
- GitHub's `*/5` and `*/30` cron delivered only a small share of its intended runs on this repo: Plan 35 N-20 counted 14 billing runs
  against about 384 expected over 8 days (**historical, measured by the plan author**). Billing reconciliation and metering
  maintenance therefore depend on an unreliable scheduler (WP-35, not started).
- Hosting: Vercel Hobby (non-commercial per Vercel's terms) and Supabase Free (500 MB, 5 GB egress, pauses after a week idle). Both
  are fine for a portfolio and wrong for paid traffic (Report 07 section 5.5, cited).
- Three older PRs are open: #83 and #84 (Plan 30 CI work) and #95 (low-data RAG). They predate Plan 35 and were not examined
  in detail here (**not verified**).

---

## 19. Project Phases and Progress

| Plan   | Subject                                                                                          | Evidence (PR numbers from the PR list) |
| ------ | ------------------------------------------------------------------------------------------------ | -------------------------------------- |
| 20, 21 | Evaluation validity repair; production evaluation campaign                                       | Oct 2026 docs; PR #57                  |
| 22     | Supabase free-tier egress breach and database optimization                                       | #59, #60                               |
| 23     | Model gateway and router                                                                         | #61, #62                               |
| 24     | Command center quota resilience                                                                  | #64 to #66                             |
| 25     | Multi-user platform: auth, quotas, metering, Stripe                                              | #68, #69, #71, #73, #74                |
| 26     | API latency, true streaming, caching, route decomposition                                        | #72                                    |
| 27     | Recommendation sessions and prompt history                                                       | #75 to #77                             |
| 28     | Citation tracing and explainability                                                              | #79                                    |
| 29     | Continuous source expansion                                                                      | #81                                    |
| 30     | CI/CD and quota resilience                                                                       | #82 merged; #83, #84 open              |
| 31     | Low-data RAG and small-scale recommender (Bayesian shrinkage, CRAG, contextual preambles, "NLI") | #85 to #88                             |
| 32     | Refactoring, observability, maintainability                                                      | #92 to #94                             |
| 34     | Evaluation testing suite and Simulation Studio (partly fabricated)                               | #96; fakes removed in #99              |
| 35     | Evidence-first evals, quality and modernization                                                  | #99 to #133 (section 35)               |

PR titles are verified from `gh api repos/rohang1411/recsy/pulls`; the content of the older PRs was **not re-verified** here. Plans
30 and 33 have no plan file in `docs/ImplementationPlans/` (verified by listing; the Plan 30 file exists only in the project folder, `plan30/`). The phase narrative is in
`docs/context/19-project-phases.md` and `phase-status-history.md`.

**Plan 26 latency figures (historical, with a caveat).** Reports 03 and 04 record a first-visible-token improvement for `/api/ask`.
They were measured on a local Postgres container with a deterministic loopback LLM provider and 30 phones (Report 04, section 2),
so they measure the application's own overhead, not Gemini or a deployed service. They are real measurements of something narrower
than the claim a reader might take from them. WP-32 (`pnpm load:ask`) is the replacement for production-like numbers.

---

## 20. Open Questions and Future Work

### 20.1 Owner decisions D1 to D8 and the owner's answers

From Plan 35 section 3 (the plan file still shows only the recommendation column) and the owner's answers on 2026-12-05 to 2026-12-09
as recorded in project memory (**owner-reported**).

| ID  | Decision                         | Owner's answer                                                                                                                       |
| --- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Commercial now or later          | (c) Commercial only after Phase 1 evidence. Stripe stays in test mode                                                                |
| D2  | Gemini paid tier                 | Stay on the free Gemini key pool. No real users' data. Everything must fit the free tier                                             |
| D3  | How to correct the public record | (a) Quiet removal, no dated public note                                                                                              |
| D4  | Human labelling time             | Owner adjudicates 20 to 25% of LLM labels                                                                                            |
| D5  | Plan 34 status                   | (b) Keep the Simulation Studio shell; backlog item in `docs/context/25-pending-tasks.md`                                             |
| D6  | Judge budget                     | About 5,000 judge calls a month nightly; about 20,000 one-off for WP-10; enforced in code; must fit the free tier                    |
| D7  | Where private eval data lives    | Local folder `EVAL_PRIVATE_DIR` with git versioning (`pnpm eval:store`). No private repo, no required GitHub Actions minutes         |
| D8  | Consent to use logged queries    | Both an opt-in toggle (a) and a privacy notice with anonymization (b); (b) is the default and the privacy page must be updated first |

**Consequences.** D1(c) plus D2 means WP-02 (compliance gate for a paid launch) and WP-44 (agentic commerce) stay unbuilt. The
audit's reasons are in Report 07 section 0: Vercel Hobby is non-commercial; Gemini's unpaid tier lets Google use prompts for product
improvement and restricts serving EEA, Swiss and UK users; the six-key pool is uncomfortable next to Google's "will not attempt to
circumvent" limits clause; Reddit's Data API terms bar commercial use without approval. None of that is resolved, it is deferred.

### 20.2 Free-tier constraints that shape every design choice

| Provider / limit                        | Value                                                                      | Source                                              |
| --------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------- |
| Gemini `gemini-3-flash-preview`         | 5 requests per minute per project per model; daily limit not measured      | Owner's local `eval:quota` run (**owner-reported**) |
| Groq `openai/gpt-oss-120b`              | 30 RPM; headers showed 1,000 requests per day and 8,000 tokens per minute  | Same (**owner-reported**)                           |
| NVIDIA NIM `nemotron-3-ultra-550b-a55b` | 40 of 40 burst requests succeeded; no limit headers; limit not measured    | Same (**owner-reported**)                           |
| Cloud session reach                     | This cloud environment cannot reach Gemini, Groq, NIM or the real database | Project memory; all live commands are the owner's   |
| Supabase Free / Vercel Hobby            | 500 MB, 5 GB egress, pauses when idle / non-commercial use                 | Report 07 section 5.5 (cited, **historical**)       |
| GitHub Actions                          | Owner has no spare minutes; evals must run locally                         | D7                                                  |

The raw quota records are in the owner's private store, not in this repo. A consequence worth stating: the answer-quality loop is
paced at about 4 requests a minute, so large evaluations are slow by design (the scorecard repeat run is 420 extraction calls).

### 20.3 How to get the first real baselines (owner steps)

None of these can run from the cloud session. Prerequisites: `.env.local` in the local repo (`mobile_recommender`) with the Gemini
keys, `GROQ_API_KEY`, `NVIDIA_NIM_API_KEY`, `DATABASE_URL` for an **evaluation** database (never production; the eval workload guard
rejects hosted Supabase for synthetic sweeps), and `EVAL_PRIVATE_DIR`. The order below is my recommendation; the commands come from
`docs/eval/README.md`.

1. **Prepare the database.** Apply migrations 0021, 0022, 0023 (`pnpm db:migrate`, then `pnpm db:smoke`) to the eval database, then run
   `pnpm ingest:reembed` so chunks carry clean text and separately embedded preambles. Do this **before** labelling, because chunk text
   changes alter content hashes and labels are keyed by `sourceId:contentHash`.
2. **Initialize the store.** `pnpm eval:store init`, then `pnpm eval:gold preflight` (presence checks only, never prints secrets).
3. **Install the seeds.** Copy `wp10-seed/` (on the owner's machine at `C:\Users\rohan\Documents\RECSY\wp10-seed\`, also in the project
   folder `wp10/`) to `$EVAL_PRIVATE_DIR/work/wp10/`. Run `pnpm eval:gold queries check`.
4. **Build labels.** `pnpm eval:gold pool`, `label --judge=groq`, `label --judge=nim`, `review build`. Grade the review page in a
   browser, then `review report --grades=<file> --record`. Proceed only if weighted kappa on the random part is 0.6 or higher. Then
   `pnpm eval:gold build --version=3.0.0`.
5. **Retrieval baseline.** `pnpm eval:retrieval:v3 run --name=baseline --record`. This is the first real number RECSY will have.
6. **Answer baseline.** `pnpm eval:answers generate --name=<label>`, `judge --judge=groq|nim`, `validate build`, grade about 100
   sentences, `validate report`, then `report --record`. Until the judge agrees with the owner, its numbers stay out of the record.
7. **Recommender baselines.** `pnpm eval:recommender extract generate`, `extract report --record`, and `rank --record`. For the WP-26
   before and after, run `rank` on the pre-PR-#129 commit and on master against the same dataset.
8. **Scorecard validity.** `pnpm eval:scorecard sample`, `repeat --runs=3`, `report --record`.
9. **Decisions that wait on those runs.** `eval:retrieval:v3 run --systems=hybrid,hybrid-rerank` then `rerank-decision` (WP-24);
   FTS rewrite on and off then `compare` (WP-21); `eval:tuning collect`, `grid`, `abstain fit` (WP-22); `eval:simulator generate`
   (WP-15); `pnpm sources:audit conflicts|sponsorship|injection|dates` dry runs (WP-27).
10. **Load test.** `pnpm load:ask --base-url=https://<preview>.vercel.app --phones=... --record` (WP-32).
11. **Publish a result.** Quote it only with its run id, for example `[run:<id>]`, then run `pnpm check:metrics`.

### 20.4 Next steps in Plan 35 (not started)

From the plan and the 2026-12-11 hand-off (project memory, **owner-reported**: the owner paused work after PR #133 and asked that
WP-33 not start until they say so).

| WP        | What                                                                                                 | Blocked by                        |
| --------- | ---------------------------------------------------------------------------------------------------- | --------------------------------- |
| WP-33     | pgvector `EXPLAIN` check for filtered search, iterative scan, tier decisions                         | Owner go-ahead; needs the eval DB |
| WP-34     | Dead code (the relaxation branch) and giant files                                                    | None                              |
| WP-35     | Reliable schedulers for billing and metering, plus daily `catalog:rates` and nightly `sources:audit` | Should precede any D1 go-live     |
| WP-36     | Backups, restore, data lifecycle                                                                     | None                              |
| WP-16     | Online eval flywheel                                                                                 | WP-43 (feedback capture)          |
| WP-40     | Token optimizations (short citation ids, cached query embeddings, deterministic spec parsing)        | Better after baselines            |
| WP-41, 42 | Remote MCP server on the current spec; open benchmark                                                | Baselines, licensing              |
| WP-43     | Feedback, sharing, "why not X", freshness, accessibility                                             | D8 (privacy page first)           |
| WP-02, 44 | Compliance gate; agentic commerce                                                                    | D1, D2 (deferred by decision)     |

Also not built from WP-12 and WP-13: nugget recall, numeric accuracy against catalog specs, and blinded pairwise preferences (they
need rater time). The docs that describe all this (`CURRENT_STATE.md`, `docs/context/*`, the change log) are meant to be updated
only when all of Plan 35 is done, per the owner's hand-off; stale text noted in this file is the result.

---

## 21. Glossary

Terms used in this file, beyond v2's glossary: **Gold set** (queries with graded relevance labels, 0 to 3); **qrels** (the label
table); **pooling** (collecting each system's top candidates so judges grade a manageable set); **judged@8** (share of the top 8
results that have a label); **weighted kappa** (agreement beyond chance between graders, weighted by how far apart grades are);
**Wilson interval** (confidence interval for a proportion); **paired bootstrap** (resampling queries to compare two systems);
**run record** (`eval-runs/<runId>.json`); **leakage** (a simulated or authored query that names the answer); **fabricated metric**
(a number produced by code that never ran the system); **unknown vs absent** (a spec the catalog does not state is not a spec the
phone lacks).

---

## 22. Change Log

v2's change log moved to `docs/context/logs/change-log-2026-Q2.md`, `-Q3.md` and `-Q4.md`. v3 itself is recorded there as a Q4
entry dated 2026-12-12. Highlights since v2's last snapshot, with PR numbers:

- 2026-12-04 to 2026-12-05: fabricated metrics removed (#99), provenance check (#100), test isolation (#101), stable chunk IDs (#102),
  numeric comparison fix (#103), AGENTS.md and the context-doc split (#104).
- 2026-12-09: private store, call budget, run records (#105, #106); WP-10 tooling and probes (#107 to #116); retrieval, answer and
  recommender harnesses (#117 to #120).
- 2026-12-10 to 2026-12-11: scorecard validity, simulator (#121, #122); embeddings, FTS, abstention, consistency check, reranker
  rule, scorer fingerprint (#123 to #128); hard constraints and source audits (#129, #130); one gateway (#131); spans and cost
  (#132); HTTP load test (#133).

---

## 23. Issues Log

v2's issues log is frozen at `docs/context/logs/issues-log-archive-2026-12.md`. The v3 view of what was wrong is the register in
section 34, which is organized by finding with its fix and status, not by date.

---

## 24. Development and Documentation Rules

Authoritative: `AGENTS.md` (98 lines, verified) and `CURRENT_STATE.md` section 24. The rules that exist because something went
wrong: never write a metric you did not measure (1); never pass a test by asserting constants (2); the repo is public, so no real
user data or corpus (3); unit tests never touch a live database or LLM (5); trust the code over the docs (15). Open PRs as drafts
with evidence for each acceptance criterion. Commit scopes are limited by `commitlint.config.mjs`. Some files are CRLF; do not
change line endings.

---

## 25. Pending Tasks and Refactors

`docs/context/25-pending-tasks.md` is the backlog. It holds the D5 Simulation Studio item and the shipped Plan 25 and Plan 26 tables.
One caution (verified): its Plan 26 table quotes "TTFVT p50 reduced 76.3% (1,180ms to 280ms)", which comes from the loopback
benchmark described in section 19. Use it only with that caveat.

---

## 26 to 33. Area documents

These v2 sections are unchanged in role; each lives in a file under `docs/context/`. See the mapping table in section 38 and
`CURRENT_STATE.md`. One-line status for each:

| v2 § | Area                                    | v3 status                                                                                                         |
| ---- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 26   | Supabase egress breach and optimization | Done in Plan 22. Query embeddings are still not cached and MMR re-fetches vectors for FTS-only hits (N-16, WP-40) |
| 27   | Multi-user platform                     | Built; billing in test mode only (D1)                                                                             |
| 28   | Security architecture                   | Sampled review found no issues (Report 07); not a penetration test                                                |
| 29   | API latency and caching (Plan 26)       | Built; numbers are local, loopback-LLM measurements (section 19)                                                  |
| 30   | Citation tracing (Plan 28)              | Built; citation excerpts no longer show preamble headers once migration 0022 and re-embed are applied             |
| 31   | Quota enforcement and usage telemetry   | Built; cost per call added in PR #132                                                                             |
| 32   | Source expansion (Plan 29)              | Built; sponsorship, conflict and date handling added in PR #130                                                   |
| 33   | GitHub Actions pipelines                | Cron reliability problem unresolved (WP-35)                                                                       |

---

## 34. What v2 Got Wrong: the Full Register

Each row: what was wrong, how it was found, how it was fixed (PR and work package), and status on `7983b37`. Finding ids come from
Report 07 (F-) and Plan 35 (N-, B-). "Built, not run" means the code and tests merged but no measurement on real data exists.

### 34.1 Integrity of the reported results

| #   | What was wrong                                                                              | Found by          | Fix                                                                                 | Status                                                                       |
| --- | ------------------------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| M1  | CI "retrieval gate" computed Recall@8 and latency from loop indices (F-E1, B1)              | Audit 2026-12-02  | Deleted `ci-retrieval-gate.ts`, its test and CI step: #99, WP-01                    | **Fixed.** Real gate built (#117), run by owner                              |
| M2  | RAG tuning and a p-value computed on synthetic hit vectors                                  | Audit             | Deleted `eval-rag-tuning.ts` and its package script: #99                            | **Fixed**                                                                    |
| M3  | Hallucination 14% to 0% from synthetic cases that skipped bad evidence                      | Audit             | Deleted the test and runner: #99                                                    | **Fixed.** Real harness #118, #119, judge unvalidated                        |
| M4  | nDCG +21% from hard-coded score vectors; 74% retention from a hard-coded constant           | Audit             | Tests rewritten as behavior tests: #99                                              | **Fixed**                                                                    |
| M5  | 32.4 s to 0.8 s and 5,780 tokens asserted from constants; sub-50 ms from a mock             | Audit             | Tests rewritten to check the request option only and RRF/MMR correctness: #99       | **Fixed.** The saving itself is unmeasured                                   |
| M6  | Fake ablations shipped in the internal eval API and UI (N-01)                               | Plan 35 v2 review | Deleted `ablation-runner.ts`, route and UI panel: #99                               | **Fixed.** Panel text to say "no measured ablation yet" is a D5 backlog item |
| M7  | Simulation Studio Q&A never called the system, always passed (N-02)                         | Plan 35 v2 review | Now calls `runPhoneQnaStream` with a real retriever and grades observed output: #99 | **Fixed** (stream path; not run live)                                        |
| M8  | The same figures copied into the guide, architecture docs, Plan 32 and code comments (N-03) | Plan 35 v2 review | Scrubbed and marked retracted: #99, history kept in Report 08                       | **Fixed.** 915 other flagged lines remain, untriaged                         |
| M9  | Recurrence after Report 01 flagged inflation on 2026-10-03 (N-04, B2)                       | Plan 35 v2 review | `check:metrics` in CI: #100, WP-04; AGENTS.md rule 1: #104                          | **Fixed by mechanism**                                                       |
| M10 | The v2 doc and CI labels told readers the numbers were production verification              | Audit             | Section retracted in place; this file replaces it as the reading copy               | **Fixed**                                                                    |

### 34.2 Evaluation design

| #   | What was wrong                                                                                      | Found by            | Fix                                                                                      | Status                         |
| --- | --------------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------- | ------------------------------ |
| E1  | No labelled data: 156 keyword queries, no chunk labels (B4)                                         | Audit               | Gold dataset tooling, private store, seeds: #105 to #116, WP-10                          | **Built, labels not produced** |
| E2  | Eval measured a different answer path than users got (N-09, B5)                                     | Plan 35 v2 review   | Streaming-path harness #118; parity test #119; `runPhoneQnaCollected` #126               | **Fixed in code**, not run     |
| E3  | Authored fixtures unadjudicated; ranker labels derived from the ranker's own signals                | v2's own eval guide | Graded labels from judges plus owner adjudication (WP-10); recommender verifier (WP-13)  | **Built, not run**             |
| E4  | Requirement extraction never evaluated: ranker personas shipped with pre-filled requirements (F-C4) | Audit               | `eval:recommender extract` on gold messages: #120                                        | **Built, not run**             |
| E5  | Public repo, nowhere private for a test split (N-05)                                                | Plan 35 v2 review   | Local private store, D7: #105, #106                                                      | **Fixed**                      |
| E6  | Capacity evidence came from a loopback LLM and a local database                                     | Audit               | `pnpm load:ask` against a real preview with SLO verdicts: #133, WP-32                    | **Built, not run**             |
| E7  | Judge trust assumed                                                                                 | Plan 35 design      | Weighted kappa 0.6 against the owner before a judge's numbers enter a record: #110, #119 | **Built, not validated**       |

### 34.3 Retrieval and answer quality

| #   | What was wrong                                                                                              | Found by             | Fix                                                                                        | Status                                                 |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| R1  | FTS ANDed every word of a long question; five of five probes returned zero FTS hits (F-R1)                  | v2 eval guide, audit | Salient-term OR query: #124, WP-21                                                         | **Behind a flag, off**; turn on only on evidence       |
| R2  | Mixed embedding populations; preamble leaked into prompts, citation excerpts and numeric check (F-R2, N-06) | Audit, Plan 35 v2    | Raw excerpt in `chunks.text`, preamble embedded separately: #123, WP-20; migration 0022    | **Code merged; migration and re-embed pending**        |
| R3  | Fusion weights, MMR lambda and the 0.72 abstention threshold were intuition (F-R3)                          | Audit                | Offline grid with paired-bootstrap rule: #125, WP-22                                       | **Tool built; defaults unchanged**                     |
| R4  | Abstention bypassed by any FTS hit (F-R4)                                                                   | Audit                | Logistic abstention model, owner-chosen false-abstain target (default 5%): #125            | **Tool built; old rule still active**                  |
| R5  | "NLI gate" was word overlap; "99" matched "999"; "5,000 mAh" failed against "5000mAh" (F-R5, N-08)          | Audit, Report 01     | Value-and-unit comparison #103; rename to consistency check, unverified marker #126, WP-23 | **Fixed** (lexical check still not entailment)         |
| R6  | Source quarantine was four static chunk ids; sponsorship and injection ignored (F-R6)                       | Audit                | Conflict detection, quarantine, sponsorship caps, injection patterns, dates: #130, WP-27   | **Code merged; audits not run; miss rates unmeasured** |
| R7  | Chunk IDs changed on every re-ingest, silently invalidating labels and citations (N-12)                     | Plan 35 v2 review    | Content-addressed IDs: #102, WP-05; migration 0021                                         | **Fixed in code; migration not applied**               |
| R8  | LLM reranker existed but was never measured (F-R reranker, v1 correction)                                   | Plan 35 v2 review    | Timed harness and keep-or-delete rule: #127, WP-24                                         | **Decision pending a run**                             |
| R9  | Filtered vector search might return fewer than k rows if the planner chose HNSW (F-R7)                      | Audit                | Planned `EXPLAIN` check: WP-33                                                             | **Open, not started**                                  |

### 34.4 Recommender and scorecard

| #   | What was wrong                                                                                         | Found by          | Fix                                                                        | Status                                                     |
| --- | ------------------------------------------------------------------------------------------------------ | ----------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| C1  | Unknown spec treated as absent, so phones with a gap were wrongly excluded (N-13, F-C2)                | Plan 35 v2 review | Tri-state features: #129, WP-26                                            | **Fixed in code.** Before and after not measured           |
| C2  | Deal-breakers matched by substring (N-18)                                                              | Plan 35 v2 review | Typed through the same matrix for 11 features: #129                        | **Partly fixed.** Platform and other terms still substring |
| C3  | Hard-coded exchange rates though an `exchange_rates` table existed (N-17)                              | Plan 35 v2 review | `loadExchangeRates`, `pnpm catalog:rates`: #129                            | **Fixed in code;** needs a daily schedule                  |
| C4  | GSMArena specs went through an LLM though they are key-value rows; prompt told model to write 0 (N-19) | Plan 35 v2 review | `gsmarena-parse.ts` deterministic rules: #129                              | **Fixed in code;** row keys not checked on live page       |
| C5  | Scorecard unvalidated, single absolute LLM judgment, self-reported confidence (F-C1, B6)               | Audit             | Validity harness: #121, WP-14                                              | **Built, not run;** shrinkage still a heuristic            |
| C6  | Scorecard not re-scored when model or prompt changed (N-14)                                            | Plan 35 v2 review | Fingerprint includes model id and prompt hash: #128, WP-25; migration 0023 | **Fixed in code;** migration not applied                   |
| C7  | Dead relaxation path (F-C3)                                                                            | Audit             | Planned delete or wire: WP-34                                              | **Open**, verified still present                           |
| C8  | No user feedback captured; sharing not implemented (N-10, N-11)                                        | Plan 35 v2 review | Planned: WP-43, then WP-16                                                 | **Open**, verified nothing writes feedback                 |

### 34.5 Platform, process and docs

| #   | What was wrong                                                                                                                               | Found by          | Fix                                                                 | Status                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Q1  | Unit tests reached `127.0.0.1:5432` and passed by swallowing the error (F-E2)                                                                | Audit             | Test isolation, setup fails on a Postgres socket: #101, WP-03       | **Fixed.** Full suite passed this session                                |
| Q2  | `pnpm lint` wrote a diagnostics file (F-E3)                                                                                                  | Audit             | Side-effect-free lint: #101                                         | **Fixed** (verified: "No report written")                                |
| Q3  | Two gateways, one unused; routing by substring of log labels; preview model first (F-L1 to L3)                                               | Audit             | One gateway, declared task classes, configurable pools: #131, WP-30 | **Mostly fixed.** Default still a preview model                          |
| Q4  | No cost per answer or GenAI spans                                                                                                            | Audit             | #132, WP-31                                                         | **Built;** spans need a backend; prices unverified                       |
| Q5  | Fast-tier model serves requirement extraction with no parity eval (F-L2)                                                                     | Audit             | Compare command documented, not run                                 | **Open**                                                                 |
| Q6  | Key pooling across six Gemini projects sits against Google's limits clause (F-L4)                                                            | Audit             | WP-02 gate; deferred by D1(c) and D2                                | **Open by decision**                                                     |
| Q7  | Billing reconciliation relied on GitHub cron that ran a small share of its runs (N-20, B7)                                                   | Plan 35 v2 review | WP-35 planned                                                       | **Open**                                                                 |
| Q8  | Paid launch on terms that forbid it: Hobby plan, unpaid Gemini, Reddit (B3)                                                                  | Audit             | Not launching: D1(c), Stripe in test mode                           | **Avoided, not resolved**                                                |
| Q9  | MCP server on protocol `2024-11-05` (audit section 2)                                                                                        | Audit             | WP-41 planned                                                       | **Open**, verified at `server.ts:334`                                    |
| Q10 | One 430 to 480 KB context doc every PR had to edit; about 133,000 tokens with the o200k tokenizer (Report 07 section 7) for an agent to read | Audit section 7   | Split plus 98-line AGENTS.md: #104, WP-50, WP-51                    | **Fixed.** `CURRENT_STATE.md` is 50,113 bytes. Token saving not measured |
| Q11 | v2 context doc described unused code as the live router and said OKLCH and a light theme existed                                             | Audit             | Corrected in place                                                  | **Fixed**, but `CURRENT_STATE.md` still has stale lines (below)          |
| Q12 | Query embeddings uncached; UUID citation tags cost many tokens (N-15, N-16)                                                                  | Plan 35 v2 review | WP-40 planned                                                       | **Open**                                                                 |

**Stale lines still in `CURRENT_STATE.md` (verified by grep, owner asked to defer doc updates):** section 10 "Not token-true
streaming"; section 8 "Deep Reasoning ... gemini-2.5-pro" and "100% free tier" wording; section 1 "Gemini 3 Flash Preview / 2.5 Pro";
no leftover reference to the deleted gateway file was found in `CURRENT_STATE.md` (grep), though Report 07, Plan 23 and the retraction history still name it as history.

---

## 35. Plan 35 Work-Package Ledger

Status words: **Merged** (code on master), **Built, not run** (merged, needs owner's local run), **Not started**, **Deferred by decision**.
PR numbers verified from the PR list (all merged 2026-12-05 to 2026-12-11).

| WP            | Title                                                        | PR(s)        | State                                                                             |
| ------------- | ------------------------------------------------------------ | ------------ | --------------------------------------------------------------------------------- |
| WP-00         | Baseline snapshot (read-only)                                | none found   | Not verified                                                                      |
| WP-01         | Remove fabricated metrics and synthetic passes               | #99          | Merged                                                                            |
| WP-02         | Compliance gate for a paid launch                            | none         | Deferred by decision (D1, D2)                                                     |
| WP-03         | Test isolation, side-effect-free lint                        | #101         | Merged                                                                            |
| WP-04         | Metric provenance rule                                       | #100         | Merged                                                                            |
| WP-05         | Stable content-addressed chunk IDs                           | #102         | Merged; migration 0021 not applied; pgvector DB test still to add                 |
| WP-10         | Gold dataset v3 tooling                                      | #105 to #116 | Built, not run; seeds authored; no labels                                         |
| WP-11         | Real retrieval harness and local gate                        | #117         | Built, not run                                                                    |
| WP-12         | Answer-quality harness on the production path                | #118, #119   | Built, not run; judge unvalidated; nuggets and numeric-vs-spec accuracy not built |
| WP-13         | Recommender evaluation                                       | #120         | Built, not run; pairwise preferences not built                                    |
| WP-14         | Scorecard validity harness                                   | #121         | Built, not run                                                                    |
| WP-15         | Multi-turn simulator with leakage controls                   | #122         | Built, not run                                                                    |
| WP-16         | Online eval flywheel                                         | none         | Not started (needs WP-43)                                                         |
| WP-20         | Clean contextual embeddings                                  | #123         | Merged; migration 0022 and re-embed pending                                       |
| WP-21         | FTS query rewrite                                            | #124         | Merged behind a flag, off                                                         |
| WP-22         | Calibrated abstention and tuned fusion                       | #125         | Tools merged; nothing fitted                                                      |
| WP-23         | Numeric check, support check, streaming behavior             | #103, #126   | Merged                                                                            |
| WP-24         | Measure the LLM reranker                                     | #127         | Harness merged; decision not run                                                  |
| WP-25         | Scorecard versioning (and conditional Bradley-Terry)         | #128         | Fingerprint merged; Bradley-Terry deliberately not built                          |
| WP-26         | Hard constraints: unknown is not absent                      | #129         | Merged; before and after not measured                                             |
| WP-27         | Source conflicts, freshness, sponsorship, injection          | #130         | Merged; audits not run                                                            |
| WP-30         | One gateway, typed tasks, pinned models                      | #131         | Merged; model pins need the owner's probe                                         |
| WP-31         | GenAI observability and cost per call                        | #132         | Merged                                                                            |
| WP-32         | Real HTTP load test with SLOs                                | #133         | Merged; not run against a deployment                                              |
| WP-33         | pgvector and tier decisions                                  | none         | Not started (owner paused)                                                        |
| WP-34, 35, 36 | Dead code; schedulers; backups                               | none         | Not started                                                                       |
| WP-40 to 44   | Token optimizations, MCP, benchmark, user features, commerce | none         | Not started (WP-44 also deferred by D1)                                           |
| WP-50, 51     | AGENTS.md and context-doc split                              | #104         | Merged                                                                            |

Note on a hand-off discrepancy: the coordinator's summary said "WP-31 draft PR #132; WP-32 only local". By the time of this snapshot
both are merged (#132 on 2026-12-11, #133 on 2026-12-11; verified with `gh api` and the git log). The Plan 35 file's own header still
reads "DRAFT v2" and most of its per-WP status lines were not updated beyond WP-23; the PR list is the source of truth.

---

## 36. Measured vs Not Measured: the Ledger

### 36.1 Measured, with source

| Fact                                                                                                                                    | Source                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 273 test files and 1,912 unit tests pass on `7983b37`; `tsc --noEmit` passes; `pnpm lint` passes; `check:metrics` passes on added lines | Commands run in this session, 2026-12-12                              |
| `check:metrics --all` reports 915 problems                                                                                              | Same session                                                          |
| 24 migration SQL files all tracked in the journal                                                                                       | `pnpm lint` consistency check, same session                           |
| `eval-runs/` contains only its README                                                                                                   | `ls` on `7983b37`                                                     |
| Repository is public                                                                                                                    | `gh api repos/rohang1411/recsy` (`visibility: public`)                |
| Fabricated-number sources and the WP-01 diff (1,751 lines removed, 398 added)                                                           | `git show --stat 3a44d08`; Report 07                                  |
| At the audit (`da48ace`, 2026-12-02): 229 test files and 1,485 tests passed in about 35 s, strict typecheck and ESLint passed           | Report 07 section 0 (**historical**)                                  |
| Seed query set size: 306 Q&A, 155 extraction, 75 recommendation                                                                         | Counted in `/mnt/project-files/wp10/queries.jsonl`                    |
| Free-tier request limits (section 20.2)                                                                                                 | Owner's local `eval:quota` output (**owner-reported**)                |
| Plan 26 first-token and latency comparisons                                                                                             | Reports 03 and 04, loopback LLM and local DB (**historical, narrow**) |

The test count grew from 1,485 at the audit to 1,912 now, which reflects the harnesses and fixes added since. Test count says the
code does what its tests say. It does not say the product is good.

### 36.2 Not measured (nothing in the repo supports a number)

- Retrieval recall, nDCG, MRR on real labels, for vector, FTS, hybrid, with and without rerank, with and without the FTS rewrite.
- Answer abstention precision and recall, false-abstain rate, phantom-citation rate, citation precision and recall, unverified-marker
  rate, first-token time against Gemini.
- Judge agreement with the owner (kappa), judge position and length bias.
- Requirement-extraction slot accuracy; ranker constraint-violation and wrongly-excluded counts, before and after WP-26.
- Scorecard test-retest noise, same-segment flips, anchor agreement, confidence calibration.
- Simulator results (retention, budget-change following, turns to a satisfying pick).
- Load-test p50 and p95, error rate, SLO verdict. Cost per answer from real traffic.
- Token or latency effect of `thinkingBudget: 0`; any effect of the contextual preamble; false-positive and miss rates of the
  source-conflict, sponsorship and injection detectors; whether article date reading cut the share of undated sources.
- Any user-facing metric (retention, satisfaction). There are no real users' data by decision D2.

**Baselines status (answering the coordinator's question directly): the owner has not produced the WP-10 gold set, the retrieval
baseline or any other run record in the repo.** `eval-runs/` is empty on master. I could not look inside the owner's private folder,
so a local, uncommitted run is **not verified either way**. If one exists, its run id and `eval-runs/<id>.json` should be committed
before any number from it is quoted.

---

## 37. Resume and Behavioral Stories: Claim and Do Not Claim

### 37.1 Safe to claim (each is verifiable in the repo)

- Built and shipped a multi-source RAG product: hybrid retrieval (pgvector, full-text, weighted RRF, MMR), cited Q&A with true token
  streaming and a citation stream guard, a multi-turn recommender, and per-phone aspect scorecards. (Architecture is in the repo; no
  quality number goes with it.)
- Built a multi-user platform: auth, atomic SQL quota leases, metering, Stripe checkout and webhooks in test mode, GDPR export and
  deletion.
- **Audited my own project's evaluation, found that headline metrics were generated by loop-index formulas and constants rather than
  measurements, removed them, retracted them in place, and added a CI check (`check:metrics`) so an unmeasured number cannot be
  merged.** This is the strongest story: it shows integrity, root-cause analysis, and fixing a process, not only code.
- Designed an evidence-first evaluation toolkit: graded relevance labels with pooling, two LLM judges from a different model family
  than the generator, human adjudication and a kappa gate, paired-bootstrap regression gates, Wilson intervals, a held-out split
  behind a `--final` flag, leakage checks, a private versioned eval store outside a public repo, and a call-budget ledger sized to
  free-tier limits. (Say "built", not "results".)
- Found a path-divergence bug where offline evals scored a different code path (buffered) than production users saw (streaming), and
  made the harness and parity test cover the stream.
- Fixed concrete correctness bugs: unknown specs treated as absent in the ranker, substring numeric matching in the answer check,
  unstable chunk IDs, scorecards not re-scored on model change, routing decided by log-label substrings.
- Consolidated two LLM gateways into one with declared task classes, added OpenTelemetry GenAI spans and per-call cost, and wrote a
  real HTTP load-test tool with SLO verdicts.
- Reduced agent context cost by splitting a very large context file into current-state plus area docs and writing a 98-line
  AGENTS.md. (The token saving itself is not measured; say "split", not "saved N tokens".)
- Test suite: 1,912 passing unit tests across 273 files, strict TypeScript, ESLint and a consistency check (measured 2026-12-12).
- Operated within free-tier limits by design: measured per-provider request limits and paced calls under them.

### 37.2 Do not claim yet

- Any retrieval, answer, ranking or scorecard quality number, including any of the retracted ones in section 17.2.
- "Reduced hallucinations", "improved recall", "validated recommendations", "statistically significant lift" or any "X% faster" for
  RECSY's answers. The audit-era latency improvement exists only against a loopback LLM.
- That the aspect scorecard is accurate or comparable across phones. It has never been validated.
- That the labelled gold set exists, that judges were validated, or that the FTS rewrite, abstention model, reranker, support check
  or hard-constraint fix improved anything. They are built and unmeasured.
- Real users, paying customers, production traffic, uptime, or a launch. Billing is test mode; no real users' data is used (D1, D2).
- Production-readiness for paid traffic (Hobby and Free tiers, unresolved data-licensing and terms questions).
- Token savings from the 98-line AGENTS.md or from `thinkingBudget: 0`.
- Cost per answer. The price table is unverified and the free tier bills zero.
- That the repo is clean of unmeasured figures: 915 flagged lines remain unreviewed.
- Anything about the open PRs #83, #84, #95, which were not reviewed here.

**Phrasing that stays true.** "I built the evaluation harness and the process that stops unmeasured numbers from shipping; the first
real baselines are the next step" is accurate. "Improved retrieval recall" is not, until a run record says so.

---

## 38. Mapping: v2 Section to v3 Section

v3 keeps v2's numbering for sections 1 to 33. Sections 34 to 38 are new. Where a v2 section was only a pointer after the WP-51
split, the v3 section contains the same pointer plus current status.

| v2 section                                    | v3 section | What changed in v3                                                               |
| --------------------------------------------- | ---------- | -------------------------------------------------------------------------------- |
| 1 Executive Summary                           | 1          | Rewritten with verified status; results framed honestly                          |
| 2 Origin Story                                | 2          | Unchanged, plus the evaluation lesson                                            |
| 3 Product Vision and Positioning              | 3          | Unchanged                                                                        |
| 4 Honest Defensibility Statement              | 4          | Sharpened with the audit and D1(c)                                               |
| 5 Target Users and Use Cases                  | 5          | Unchanged, plus honest fit table                                                 |
| 6 Feature Inventory                           | 6          | Summary and the two verified gaps (feedback, sharing)                            |
| 7 System Architecture                         | 7          | Adds streaming, one gateway, spans, stable chunk IDs, private store              |
| 8 Tech Stack                                  | 8          | Notes stale model rows                                                           |
| 9 Data Model                                  | 9          | Migrations 0021 to 0023, application status                                      |
| 10 Retrieval and Chat Q&A                     | 10         | Plan 35 changes table; path-divergence finding                                   |
| 11 Recommender Pipeline                       | 11         | Tri-state constraints, FX, GSMArena parser, open items                           |
| 12 Aspect Scorecard Agent                     | 12         | Validity harness, fingerprint, conditional Bradley-Terry                         |
| 13 Ingestion Pipeline                         | 13         | Stable IDs, clean text, dates, sponsorship                                       |
| 14 LLM Infrastructure                         | 14         | One gateway, declared tasks, spans, defaults still preview                       |
| 15 Design System                              | 15         | Unchanged                                                                        |
| 16 Observability, Ops and Security            | 16         | Spans, cost, load test                                                           |
| 17 Testing and Evaluation (retracted metrics) | 17         | Full retraction, how found and fixed, new toolkit, private store, gold set state |
| 18 CI/CD and Deployment                       | 18         | Fake gate gone, provenance check, scheduler problem                              |
| 19 Project Phases and Progress                | 19         | Plans 20 to 35 table                                                             |
| 20 Open Questions and Future Work             | 20         | D1 to D8 with answers, free-tier limits, baseline steps, next WPs                |
| 21 Glossary                                   | 21         | Adds evaluation terms                                                            |
| 22 Change Log                                 | 22         | Pointer plus Plan 35 highlights                                                  |
| 23 Issues Log                                 | 23, 34     | Pointer; the register is section 34                                              |
| 24 Development and Documentation Rules        | 24         | Points to AGENTS.md                                                              |
| 25 Pending Tasks                              | 25         | Pointer plus a caveat on Plan 26 figures                                         |
| 26 Egress Quota Breach                        | 26         | One-line status                                                                  |
| 27 Multi-User Platform                        | 27         | One-line status                                                                  |
| 28 Security Architecture                      | 28         | One-line status                                                                  |
| 29 API Latency and Caching (Plan 26)          | 29         | One-line status, loopback caveat                                                 |
| 30 Citation Tracing                           | 30         | One-line status                                                                  |
| 31 Quota Enforcement                          | 31         | One-line status                                                                  |
| 32 Source Expansion                           | 32         | One-line status                                                                  |
| 33 GitHub Actions Pipelines                   | 33         | One-line status                                                                  |
| (none)                                        | 34         | **New:** register of what v2 got wrong                                           |
| (none)                                        | 35         | **New:** Plan 35 work-package ledger                                             |
| (none)                                        | 36         | **New:** measured vs not measured                                                |
| (none)                                        | 37         | **New:** resume claim and do-not-claim list                                      |
| (none)                                        | 38         | **New:** this mapping                                                            |

**Where the v2 text itself lives.** Untouched: `/mnt/project-files/plan25/RECSY_V2_PROJECT_CONTEXT.md` and
`/mnt/project-files/plan26/device/RECSY_V2_PROJECT_CONTEXT.md` (full copies, kept as the historical record), and the old `§N` text
word for word in `docs/context/*` and `docs/context/logs/*`. The retracted section 17 text is in
`docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md`.
