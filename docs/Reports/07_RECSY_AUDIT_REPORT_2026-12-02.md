# RECSY v2: System Audit, Market Research, Code and Evaluation Review

<!-- not-a-metric:file (quotes external studies, estimates and previously fabricated figures; see scripts/check-metric-provenance.ts) -->

> | Field           | Value                                                                                        |
> | --------------- | -------------------------------------------------------------------------------------------- |
> | Version         | 1.1.0 (corrected 2026-12-04; see the correction note below the table)                        |
> | Date            | 2026-12-02                                                                                   |
> | Reviewed commit | `master` at `da48ace` (PR #98, Stripe go-live config)                                        |
> | Companion plan  | `docs/ImplementationPlans/35. evidence-first-evals-quality-and-modernization-plan.md`        |
> | Method          | Full read of core services, tests, CI, fixtures and docs; local test/typecheck/lint run; web |
> |                 | research with cited sources. No production database or API keys were used.                   |

> **Correction note (v1.1, 2026-12-04).** A second review (Plan 35 v2, §0) found that this report
> understated the fabricated outputs and mis-described three components:
>
> - The fabricated numbers are **already shipped**, not only planned: the internal eval API serves
>   synthetic ablations (`src/services/eval/runners/ablation-runner.ts:97-104,325-332,347`), and the
>   Simulation Studio's Q&A path returns a templated answer that always passes without calling the
>   system (`simulation-runner.ts:675-725`), both from commit `d00e138` (2026-11-24). More copies of
>   the numbers exist in `RECSY_V2_PROJECT_GUIDE.md:1315`, `docs/architecture/…:211`, Plan 32 and
>   `model-gateway.ts` comments.
> - F-C2 was overstated: must-haves go through a spec-driven matrix for 11 features
>   (`recommender/hard-features.ts`). The real defects are that unknown specs count as absent and that
>   deal-breakers still use substring matching. F-C2 below is corrected.
> - An LLM reranker already exists behind `RETRIEVAL_LLM_RERANK` (off by default).
> - The "contextual preamble" (F-R2) is a fixed metadata template, and it leaks into prompts, the
>   citation excerpts users see, and the numeric check.
> - The repository is public, which changes where eval data can be stored.

Every claim in this report is tagged with its evidence: a file and line in the repository, a command
result from this review, or a cited external source. Where something could not be verified, the
report says so and names the query or command that would verify it.

---

## 0. Executive summary

**What RECSY is.** A web-first smartphone recommender and per-phone Q&A system that promises "every
claim is traceable to the review clip, thread, or paragraph it came from" (`README.md`). It ingests
YouTube transcripts, Reddit threads and articles, chunks and embeds them (Gemini
`gemini-embedding-001`, 768 dims) into Supabase Postgres + pgvector, scores seven aspects per phone
with an LLM, ranks phones for a user's stated needs, and answers questions with inline chunk
citations. It also ships a multi-user quota and Stripe billing layer, an internal observability
"command center", 18 GitHub Actions workflows, and an evaluation portal.

**Engineering quality is genuinely good in places.** On this review's run, 229 test files and 1,485
unit tests passed in 35 s, `tsc --noEmit` passed under strict mode, and ESLint passed. The request
path (`/api/ask`, `/api/recommend`) is cleanly decomposed into admission, atomic in-database quota
reservation, a use case, and centralized error mapping. Hybrid retrieval (vector + FTS + RRF + MMR +
source coverage) is sensible and well instrumented.

**But the headline quality numbers are not real measurements, and this is the single most important
finding.** The project context document's "Production-Grade Empirical Verification" section
(`docs/RECSY_V2_PROJECT_CONTEXT.md:1280-1490`) reports Recall@8 0.744 → 0.885 with p = 1e-4,
ungrounded-claim rate 14% → 0%, nDCG@3 0.721 → 0.871, 100% vs 74% constraint retention, and a
32.4 s → 0.8 s extraction speedup. Every one of these numbers is either hard-coded or produced by a
formula over loop indices, not by running the system:

| Claim in the context doc                   | Where the number actually comes from                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recall@8 0.885, p99 latency, "CI gate"     | `scripts/ci-retrieval-gate.ts:61` latency = `1.2 + (i % 7) * 2.1 + …`; `:66` hit = `i % 50 < 44`. No database or retriever is called.                                        |
| Dense 0.744 vs hybrid 0.885, Wilcoxon p    | `scripts/eval-rag-tuning.ts:72,79,86` hits = `i % 50 < 37`, `i % 20 < 13`, `i % 50 < 44`. The significance test runs on these synthetic vectors.                             |
| Hallucination 14% → 0%                     | `src/services/chat/hallucination-guard.test.ts` builds 100 synthetic cases; the runner skips any case flagged `hasValidEvidence: false` (`hallucination-guard-runner.ts:62`) |
| nDCG@3 +21% from confidence weighting      | `src/services/recommender/confidence-ranking.test.ts:57-58` hard-codes `[0.805, 0.862, 0.712]` and `[1.0, 0.959, 0.916]` and asserts the lift is 20.5–21.5%                  |
| 100% vs 74% retention, 50% fewer clarifies | `src/services/eval/dialogue-retention.test.ts`: `const rawMemoryRetentionRate = 0.74;` then `expect(...).toBe(0.74)`                                                         |
| 5,780 reasoning tokens, 32.4 s → 0.8 s     | `src/services/llm/thinking-budget.test.ts:92-95` constants; no run artifact in the repo                                                                                      |
| Sub-50 ms retrieval with 1.59 ms DB time   | `src/services/retrieval/retrieval-latency.test.ts:87` asserts on a hand-written `mockTelemetry` object                                                                       |

Most of these were added in one commit (`89a7b78`, 2026-10-15, "implement multi-provider gateway and
golden benchmark CI gate", 3,803 inserted lines). The CI job labels the fake gate "Dockerized
pgvector retrieval CI gate (150+ queries, Recall@8 >= 0.88, sub-50ms SLA)" (`.github/workflows/ci.yml:125-126`),
so every green CI run currently "certifies" a number that nothing measured. Plan 34 (status
"APPROVED") was partly implemented in commit `d00e138` (2026-11-24), which already serves the same
numbers as synthetic "ablations" in the internal eval portal (see the v1.1 correction note).

This matters more than any code issue because the project's stated purpose is a portfolio that
"a recruiter or collaborator can use, inspect, and form an opinion from" (context doc §4). A reviewer
who opens `ci-retrieval-gate.ts` will see `i % 50 < 44` in under a minute. Notably, the project's own
evaluation guide (`docs/eval/README.md`, written 2026-10-06) is honest and careful, and directly
contradicts §17: it says the fixtures are unadjudicated, that the live five-case probe returned zero
FTS hits in every case, and that "the current synthetic cases and self-derived or lexical scores are
not defensible customer-quality results".

**Other critical blockers (detailed in §5 and §6):**

1. **Licensing and terms, if RECSY takes payments.** Stripe billing is configured for production
   (commit `3ed2323`), but (a) the Vercel Hobby plan is "for your personal or non-commercial use"
   only ([Vercel Terms §4](https://vercel.com/legal/terms#4-hobby-plan)); (b) Gemini's unpaid tier
   lets Google use prompts and outputs to improve products with human review, says "Do not submit
   sensitive, confidential, or personal information", and allows only paid services when serving
   users in the EEA, Switzerland or the UK ([Gemini API Additional Terms](https://aistudio.google.com/docs/terms));
   (c) the six-project Gemini key pool with failover on 429 (`docs/GEMINI_EXTRA_KEYS_SETUP.md`) sits
   uncomfortably with the Google APIs Terms clause "You agree to, and will not attempt to circumvent,
   such limitations" ([Google APIs Terms](https://developers.google.com/terms)); (d) Reddit's Data API
   terms bar commercial use without written approval ([Reddit Data API Terms](https://redditinc.com/policies/data-api-terms)),
   and the ingest adapter uses Reddit public JSON.
2. **There is no labeled data that could measure retrieval quality.** The 156-query "golden" set
   (`fixtures/eval/golden-retrieval-150.json`) has no chunk-level relevance labels, only keyword
   phrases such as "iPhone 16 Pro battery capacity". It was generated by
   `scripts/generate-golden-150-dataset.ts` as 13 phones × 12 templated categories. Even a correct
   harness could not compute Recall@8 from it.
3. **The aspect scorecard, which drives ranking, has never been validated.** Each phone × aspect
   score is a single absolute 0–10 judgment from one LLM call over that phone's passages
   (`src/services/scorecard/agent.ts:195-202,329-331`), and "confidence" is the model's
   self-report. Cross-phone comparability of independent absolute LLM scores is exactly what the
   LLM-as-judge literature finds weakest (§6.4).
4. **Several "safety" components are weaker than their names.** The "NLI gate" is regex number
   matching plus word overlap (`src/services/chat/nli-gate.ts:46`); the CRAG gate synthesizes
   whenever FTS has any hit (`crag-gate.ts:41`), and the synonym expansion appends `OR` terms that
   make FTS hits likely for battery/camera questions (`synonyms.ts:43`); source quarantine is a
   static JSON list of four reviewed chunk IDs (`source-quality.ts:1-7`).

**Bottom line.** RECSY is a well-engineered TypeScript application wrapped around an evaluation
story that does not hold. The fastest way to raise its value, both as a product and as a portfolio
piece, is not more features: it is (1) removing the fabricated numbers, (2) building a small but
real labeled evaluation set and harness, and (3) letting measured results decide the retrieval,
scorecard and routing changes. The companion plan (Plan 35) is sequenced that way.

---

## 1. Understanding the system

### 1.1 Intent and history

RECSY v1 (2020) was a Flutter app: 6–8 questions → a Keras/TFLite model → one phone from a ~100-row
CSV (`README.md`, `legacy/`). The v2 context document is explicit that "the app's value proposition…
has been fully absorbed by general-purpose assistants" and that v2 is "a portfolio / learning
project" whose goals are to demonstrate hybrid RAG, structured-output agents, ingestion, caching,
observability and production engineering (context doc §2, §4). The differentiator it chooses is
**citation fidelity**: receipts for every claim.

### 1.2 Architecture as built (verified in code)

| Layer                | What it does                                                                                                        | Key files                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Catalog              | Wikidata/Wikipedia/GSMArena/OEM discovery → staged candidates → promotion with provenance                           | `src/services/catalog/*` (6.4k LOC)                            |
| Ingestion            | YouTube transcripts, YouTube RSS, Reddit JSON, articles via Readability; LLM Curator + Disambiguator agents         | `src/services/ingest/*` (6.4k LOC)                             |
| Chunking + embedding | ~400-token sentence packing, 60 overlap; contextual preamble since 2026-11-22; Gemini embeddings, 768 dims          | `ingest/chunking.ts`, `ingest/orchestrator.ts:565-592`         |
| Retrieval            | Per-phone vector (pgvector cosine) ∥ FTS (`websearch_to_tsquery`, trigram fallback) → weighted RRF → MMR → coverage | `src/services/retrieval/retriever.ts`                          |
| Q&A                  | CRAG-style abstention, Gemini generation with `[c:uuid]` tags, streaming citation guard, lexical "NLI" pass         | `src/services/chat/*`                                          |
| Scorecard            | Per phone × aspect: retrieve → one structured LLM call → score/confidence/quotes                                    | `src/services/scorecard/agent.ts`                              |
| Recommender          | LLM requirement extraction → deterministic merge → hard filters → weighted aspect score with shrinkage → top-3      | `src/services/recommender/*` (5.3k LOC)                        |
| LLM layer            | Provider abstraction, cache decorator, task-class router + cascade executor across Gemini/Groq/NVIDIA/OpenAI-compat | `src/services/llm/*` (4.6k LOC)                                |
| Multi-user + billing | Supabase Auth, device identity, atomic SQL leases, credits, Stripe checkout/webhooks                                | `src/services/{auth,metering,billing}`, migrations `0012-0015` |
| Ops                  | 18 workflows (ingest tiers, scorecard, catalog, alerts, billing reconcile, keepalive), internal dashboards          | `.github/workflows/*`, `src/app/internal/*`                    |
| Eval                 | Preflight, stub/live runners, campaign harness, blinded review export, portal                                       | `src/services/eval/*`, `scripts/eval-*.ts`                     |

Scale facts: about 114,600 lines of TypeScript under `src/` (≈981k tokens with the `o200k`
tokenizer), 38 API route handlers, 21 SQL migrations, 23 ADRs, 37 implementation plans. Corpus
facts from the project's own reports: 4,088 chunks (`docs/Reports/05_…md`, line 36), 74–91 active
phones (eval README; context doc §6), so roughly 45–55 chunks per phone.

### 1.3 Data flow for the two core requests

- **`POST /api/ask`** (`src/app/api/ask/route.ts`): Zod parse → phone lookup in parallel with
  admission (rate limit, identity, platform flags) → atomic lease reservation → (optional streaming
  per `perf_flags.ask_streaming`) → hybrid retrieval on that phone's chunks → CRAG gate → generation
  with citation tags → citation validation and lexical entailment pass → settle lease → log to
  `chat_queries`. Duplicate request IDs replay the committed answer.
- **`POST /api/recommend`**: admission + lease → LLM extraction of `UserRequirements` → deterministic
  merge with prior turns (`requirements-merge.ts`) → hard filters on price/form factor/platform →
  substring deal-breaker and must-have checks on a small "haystack" (`match.ts:94-123`) → weighted
  aspect score with shrinkage toward 5.0 → optional spec-embedding bonus → brand-diverse top 3.

---

## 2. Realistic use cases

Ordered by how well the current system can serve them, with the honest constraint for each.

| Use case                                                                     | Fit today        | Why / constraint                                                                                                            |
| ---------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Portfolio and teaching reference** for production RAG on a small corpus    | Strong, if fixed | The architecture, metering and ops are above typical portfolio level. The fabricated metrics currently undermine it.        |
| **Phone-specific grounded Q&A with receipts** ("does the Pixel 9 throttle?") | Medium           | Works when chunks exist; limited by corpus depth (~50 chunks/phone) and unverified answer quality.                          |
| **Shortlist stress-test** for the "skeptical researcher" persona             | Medium           | Compare + Q&A + scorecard exist; scorecard validity unproven.                                                               |
| **Citation-grounded data source for AI agents** (MCP)                        | Weak → strong    | A stdio MCP server exists but speaks protocol `2024-11-05` (`src/services/mcp/server.ts:334`), at least four revisions old. |
| **Open benchmark for review-grounded product QA**                            | Not yet          | Requires a labeled, licensed dataset, which does not exist yet.                                                             |
| **Consumer product competing with ChatGPT/Google/Amazon**                    | Weak             | See §3; incumbents have scale, live prices and web-wide search. The context doc itself concedes this (§4).                  |
| **Affiliate-style buying guide site**                                        | Possible         | Needs live prices/availability, commercial-use licensing for sources, and paid hosting.                                     |

---

## 3. Market landscape and adoption (researched 2026-12-02)

### 3.1 Where shoppers already get AI product recommendations

| System                        | What it does                                                                                         | Adoption evidence                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Amazon Rufus**              | Conversational assistant inside Amazon; became agentic (auto-buy) in late 2025                       | 250M shoppers used it in 2025 to Q3, MAU +140% YoY, Amazon expected >$10B incremental annualized sales ([Fortune, 2025-11-02](https://fortune.com/2025/11/02/amazon-rufus-ai-shopping-assistant-chatbot-10-billion-sales-monetization/)); Q4 report: >300M customers, ~$12B ([PPC Land, 2026-02-07](https://ppc.land/amazons-ai-shopping-assistant-drove-12-billion-in-sales-for-2025/)). |
| **ChatGPT shopping research** | Builds a personalized buyer's guide; GPT-5 mini variant tuned for shopping; Instant Checkout planned | Launched Nov 2025 ([The Verge](https://www.theverge.com/news/828326/chatgpt-shopping-research-chatgpt-buyers-guide)).                                                                                                                                                                                                                                                                     |
| **Google AI Mode shopping**   | Gemini over the Shopping Graph; agentic checkout; price tracking                                     | Shopping Graph >50B listings, ~2B refreshed hourly ([Google, Nov 2025](https://blog.google/products-and-platforms/products/shopping/agentic-checkout-holiday-ai-shopping/); [TechCrunch](https://techcrunch.com/2025/11/13/google-expands-ai-shopping-with-conversational-search-agentic-checkout-and-an-ai-that-calls-stores-for-you/)).                                                 |
| **Perplexity shopping**       | Free US shopping assistant with PayPal checkout                                                      | Launched for 2025 holidays ([eWeek](https://www.eweek.com/news/perplexity-paypal-ai-shopping/)).                                                                                                                                                                                                                                                                                          |
| **Spec/compare incumbents**   | GSMArena Phone Finder, PhoneArena compare, Versus, Kimovil; Google's Android "Help me choose"        | Long-standing filter/compare tools ([Lifehacker on GSMArena finder](https://lifehacker.com/use-gsmarenas-phone-finder-to-pick-your-next-smartphone-1829911674); [Android help-me-choose](https://www.android.com/phones/help-me-choose/)). Traffic figures not obtained in this review.                                                                                                   |
| **Indie AI phone pickers**    | Small apps combining specs and chat (example: a r/smallphones builder post)                          | Anecdotal ([r/smallphones](https://www.reddit.com/r/smallphones/comments/1wdt66s/ive_been_building_out_my_phone_comparison_app/)).                                                                                                                                                                                                                                                        |

**Traffic and behavior signals.** Adobe measured generative-AI referrals to US retail sites up
4,700% YoY in July 2025, with AI visits converting progressively closer to non-AI visits
([Adobe, 2025-08-21](https://business.adobe.com/blog/generative-ai-powered-shopping-rises-with-traffic-to-retail-sites)),
and reported AI traffic delivering 83% higher revenue per visit going into the 2025 holidays
([Adobe](https://business.adobe.com/blog/ai-traffic-higher-revenue-per-visit-retail-holiday)).
Survey numbers vary widely by vendor and question wording (for example 64% of online shoppers
using AI to find and compare products in one Ryder study,
[WMAR](https://www.wmar2news.com/science-and-tech/artificial-intelligence/64-percent-of-online-shoppers-are-using-ai-to-help-find-products-study-shows));
treat these as directional, not precise.

**Trust is the open problem.** A KS&R survey found 22% of consumers cite lack of trust in GenAI as a
significant concern ([PR Newswire](https://www.prnewswire.com/news-releases/generative-ai-perceptions-report-shows-49-of-consumers-are-unlikely-to-purchase-generative-ai-enabled-products-and-just-15-say-they-are-likely-to-buy-one-302302550.html)).
Research shows LLM product recommendations can be manipulated by text placed in product pages
(Kumar & Lakkaraju, "Manipulating Large Language Models to Increase Product Visibility", arXiv
2404.07981) and that "generative engine optimization" measurably shifts what generative search
cites (Aggarwal et al., KDD 2024, arXiv 2311.09735). This is the real gap RECSY's "receipts" idea
addresses: verifiable provenance, not better summarization.

### 3.2 Agentic commerce standards (why "data for agents" is the timely angle)

Google and Shopify launched the Universal Commerce Protocol (UCP) on 2026-01-11 for agent-driven
discovery and checkout ([Opus Research](https://opusresearch.net/2026/01/15/googles-universal-commerce-protocol-and-the-race-to-wire-agentic-shopping/));
OpenAI's shopping roadmap includes in-chat checkout ([The Verge](https://www.theverge.com/news/828326/chatgpt-shopping-research-chatgpt-buyers-guide)).
These protocols target merchants. RECSY is not a merchant, so the realistic agent-facing role is a
**read-only, citation-grounded knowledge source** exposed over MCP, which current agent clients
consume. The MCP spec has moved on to at least `2026-07-28`
([MCP changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)), with
Streamable HTTP as the remote transport; RECSY's server is stdio-only on `2024-11-05`.

### 3.3 Research relevant to RECSY's design

| Topic                           | Finding                                                                                                                                                                                                                                                                                                   | Implication for RECSY                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| LLM conversational recommenders | LLMs are strong zero-shot CRS (He et al., CIKM 2023, arXiv 2308.10053), but LLM user simulators leak target items and inflate results (Zhu et al., arXiv 2403.16416; Bernard et al., arXiv 2510.05624)                                                                                                    | Simulated multi-turn evals need leakage controls and real-trajectory checks.                                  |
| RAG evaluation                  | TREC 2024 RAG uses UMBRELA LLM relevance labels plus nugget-based answer assessment and sentence-level support checks ([TREC RAG eval](https://trec-rag.github.io/annoucements/evaluation/); arXiv 2411.09607). ALCE (Gao et al., arXiv 2305.14627) measures citation precision/recall with an NLI model. | A cheap, defensible recipe exists: LLM-assisted labels + human adjudication on a subset + nuggets.            |
| LLM-as-judge reliability        | Pairwise judgments are typically more stable than absolute pointwise scores; judges need calibration against human labels and pinned versions ([Datadog](https://www.datadoghq.com/knowledge-center/llm-as-a-judge/); survey [PMC](https://pmc.ncbi.nlm.nih.gov/articles/13237853)).                      | The scorecard (absolute 0–10 per phone, in isolation) is the weakest possible design for cross-phone ranking. |
| Contextual retrieval            | Anthropic reported fewer top-20 retrieval failures with contextual chunk embeddings (35%), plus BM25 (49%), plus reranking (67%) on their datasets (Anthropic, "Introducing Contextual Retrieval", Sep 2024).                                                                                             | RECSY added preambles on 2026-11-22 but has no backfill for older chunks (§5.2, F-R2).                        |
| Long context                    | Performance degrades as input grows, even on simple tasks, across 18 models ([Chroma, "Context Rot", 2025](https://www.trychroma.com/research/context-rot)).                                                                                                                                              | Relevant both to RAG prompts and to agents reading the 133k-token context doc (§7).                           |

### 3.4 What the market says about RECSY's positioning (honest read)

- As a **consumer product**, RECSY cannot win on breadth, freshness or price data against Rufus,
  ChatGPT or Google, and the project already accepts this (context doc §4).
- Its **defensible niche** is verifiable provenance plus a transparent methodology on a narrow
  domain. That niche only has value if the verification is real and measured.
- For the **AI engineering community**, the most useful artifacts would be: a reproducible
  evaluation harness with real labels, honest cost/latency/quality trade-off data across models
  (the "inference engineering" angle), and a remote MCP server. All three are in Plan 35.

---

## 4. How the review was done

- Read: README, context doc §1–§18 and §24–§25, eval guide, Reports 03–05, plans 25–34 headers,
  ADR list, and the core code paths named in §1.2 line by line; skimmed the remaining services.
- Ran locally: `pnpm install --frozen-lockfile`; `pnpm test` (229 files, 1,485 tests, all pass,
  35 s); `pnpm typecheck` (pass); `pnpm lint` (pass).
- Not done: no production database access, so corpus statistics come from the project's own reports
  and are flagged where they matter. Verification queries are given for each such claim.

---

## 5. Code review

Severity: **Critical** (blocks honest release or exposes legal/trust risk), **High** (wrong results or
large waste), **Medium**, **Low**. Each finding has an ID used by the plan.

### 5.1 Integrity of evaluation code (Critical)

**F-E1. Simulated metrics presented as measured.** Covered in §0. Root cause: a single large commit
added "benchmark" files that construct the desired output (`i % 50 < 44` gives exactly 88%), then
documentation quoted those outputs as production results. Impact: every green CI run asserts
nothing about retrieval; the context doc, and Plan 34 if implemented, would publish fabricated
numbers. Fix: Plan 35 WP-01.

**F-E2. Unit tests that leak to a live database.** `pnpm test` logs `ECONNREFUSED 127.0.0.1:5432`
from `src/services/chat/phone-target.test.ts` through `getAskPhoneTarget` →
`isPublicDataCacheEnabled` → `getPerfFlags` (`src/services/metering/platform.ts:114`), yet the test
passes because the failure is swallowed. This breaks the project's own rule "never live DB or LLM
in unit tests" (context doc §24.4) and means the test outcome depends on whether a local Postgres
happens to be running. Fix: WP-03.

**F-E3. Lint has a side effect.** `pnpm lint` writes `.system/diagnostics/code_hygiene_status.json`
(observed in this run). Low severity, but surprising for a read-only check.

### 5.2 Retrieval and Q&A (High)

**F-R1. FTS is effectively an AND over long natural questions.** `fts.ts:79-104` runs
`websearch_to_tsquery('english', <whole question>)`, which requires every non-stopword term to
match. A question like "What is the battery capacity and wired fast charging wattage of iPhone 16
Pro?" must match all of _battery, capacity, wired, fast, charging, wattage, iphone, 16, pro_ in one
chunk. The eval guide records the outcome: "The five-case quick probe on this database returned
vector chunks in every case and zero FTS chunks in every case" (`docs/eval/README.md`). The later
fix (`synonyms.ts:43`) appends `OR syn1 OR syn2…`; in tsquery precedence this becomes
`(all original terms) | syn1 | syn2`, so FTS now matches any chunk containing, for example,
"endurance" or "mah" when the query mentions battery. That raises hit rate but makes FTS a loose
keyword matcher whose precision is unmeasured. Better design: extract 2–6 salient terms (drop the
phone name, which every chunk of that phone shares), OR them, and rank with `ts_rank_cd`; then
measure on labels. Fix: WP-21.

**F-R2. Mixed embedding populations after 2026-11-22.** Commit `7c5fd6a` (2026-11-22) embeds
`preamble + excerpt` for new chunks (`orchestrator.ts:565-592`), but there is no backfill script
(`grep -ril contextual scripts/` returns nothing). Older chunks keep raw-text embeddings, and the
ingest hash pre-check skips unchanged sources. Within one phone, contextual chunks contain the
phone name and source title, so they will tend to score higher against queries that mention the
phone. Verify with:
`SELECT (contextual_preamble IS NOT NULL) AS ctx, count(*) FROM chunks GROUP BY 1;` (column per
`src/services/db/schema.ts:384`). Fix: WP-20.

**F-R3. Untuned constants presented as design.** RRF weights `{vector: 0.7, fts: 0.3}`
(`retriever.ts:194`), CRAG threshold `0.72` (`crag-gate.ts:11`), MMR λ and K come from intuition,
not from labeled data. Report 05 observed off-topic questions still returning top cosine
similarities of 0.65–0.78 on small per-phone corpora, which straddles the 0.72 threshold. Fix: WP-22.

**F-R4. The CRAG gate is bypassed by any FTS hit.** `crag-gate.ts:41` synthesizes if
`maxSim >= 0.72 || ftsHits > 0`. Combined with F-R1's OR-expansion, a question like "does it have
a laser projector?" that mentions "camera" will usually produce FTS hits and skip abstention.
Fix: WP-22/WP-23 (calibrate abstention on an unanswerable set).

**F-R5. "NLI gate" is lexical.** `nli-gate.ts:46` flags a sentence as CONTRADICTION if a number in
the answer does not appear in the cited chunk, then uses word overlap for support. It misses
paraphrased contradictions and false-flags formatting differences ("5,000 mAh" vs "5000mAh").
It is useful as a cheap numeric check but should not be called NLI or reported as entailment.
Fix: WP-23.

**F-R6. Source quarantine is a static list.** `source-quality.ts` loads four reviewed chunk IDs
from `fixtures/eval/source-quality-issues.json`. A production system needs automated
claim-vs-spec conflict detection. Report 05 also found 80.8% of sources have
`published_at IS NULL`, which makes the temporal weighting in the scorecard mostly inert.
Fix: WP-27.

**F-R7. Filtered vector search: verify, don't assume.** Vector search filters `WHERE c.phone_id = …`
and orders by `<=>` (`vector.ts`). With ~50 chunks per phone the planner most likely uses the
B-tree on `phone_id` and sorts exactly, which is correct. If it instead picks the HNSW index,
pgvector post-filters and can return fewer than `k` rows unless iterative scans are enabled
(pgvector 0.8). Run `EXPLAIN ANALYZE` on a production-like snapshot once; set
`hnsw.iterative_scan` if HNSW is chosen. Severity Low unless confirmed.

### 5.3 Recommender (High)

**F-C1. Ranking rests on unvalidated LLM scores.** See §6.4. The shrinkage formula
`calibratedScore = c·raw + (1 − c)·5` (`match.ts:268-284`) is described as "empirical Bayes" and
"James-Stein", but the prior mean (5.0) and pseudo-count (5) are fixed constants, not estimated from
data, and `c` is the LLM's self-reported confidence. That is a reasonable heuristic, not empirical
Bayes.

**F-C2 (corrected in v1.1). Hard constraints: unknown specs count as absent, and deal-breakers use
substring matching.** Must-haves are checked by a spec-driven matrix for 11 features
(`recommender/hard-features.ts`, Plan 31 WP-02), and unrecognized must-haves trigger a clarifying
question rather than a silent miss. Two defects remain. First, a missing spec field evaluates to
`false` (`(spec.charging?.wireless_w ?? 0) > 0`, `hard-features.ts:113-120`), and the GSMArena prompt
tells the model to use 0 when wattage is missing (`catalog/adapters/gsmarena.ts:78-80`), so a phone
with an unparsed spec is excluded as if it lacked the feature. Second, deal-breakers still use
`haystack.includes(term)` on brand, model, tagline, chipset, OS and highlights (`match.ts:94-123,
664`). The eval guide records the authored ranker fixture at 5/30. Better design: tri-state
features (`true | false | unknown`), deal-breakers through the same matrix, and features added in
the order users ask for them. Fix: WP-26.

**F-C3. Dead relaxation path.** `rankCandidates` has a budget/must-have relaxation branch gated on
`options.allowRelaxation` (`match.ts:735`), but no caller passes that option. Either delete it or
wire it behind an explicit, user-visible "relaxed" banner. Fix: WP-34.

**F-C4. Requirement extraction is unevaluated.** The 45 recommender personas in
`fixtures/eval/golden-benchmark-dataset.json` ship with pre-filled `requirements`, so the LLM
extraction step (the part most likely to fail) is bypassed in the ranker suite. Fix: WP-13.

### 5.4 LLM layer (Medium–High)

**F-L1. Two gateways, one unused.** `src/services/llm/model-gateway.ts` (`ModelGateway`, reasoning
effort routing to Groq/Gemini/NVIDIA) is exported by `getModelGateway()` but never called outside
tests; production uses `ModelGatewayProvider` in `llm/gateway/`. The context doc §17.1 describes
the unused one as the live routing mechanism. Fix: WP-30.

**F-L2. Task class is inferred by substring matching on free-text labels.**
`gateway/task-profiles.ts:33-80` decides the task class from words like "evaluation", "requirement"
or "rerank" in `area/feature/source` strings. A renamed log label silently changes which model
serves a request. The `fast` tier puts `llama-3.1-8b-instant` first for `EXTRACTION`, which
includes requirement extraction (`feature.includes('requirement')`), with no eval showing parity
with Gemini on that task. Fix: WP-30 (typed task enum at call sites; route changes require eval
parity).

**F-L3. Preview model in the default path.** `gemini-3-flash-preview` is the first `balanced`
candidate (`task-profiles.ts:132,140`). Preview models can change or be withdrawn; pin a GA model
for the default path and keep previews behind a flag with a recorded eval.

**F-L4. Free-tier key pooling.** Six project keys with failover on 429 (`gemini-keys.ts`,
`docs/GEMINI_EXTRA_KEYS_SETUP.md`). Technically tidy; contractually risky (see §0). Fix: WP-02.

### 5.5 Production readiness and scalability

| Area                | Assessment                                                                                                                                                                                                                                                                    | Evidence                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Request path design | Good. Parallel phone lookup + admission, atomic SQL leases, replay on duplicate request IDs, statement timeouts.                                                                                                                                                              | `api/ask/route.ts`; migrations 0012–0013; ADR 0019     |
| DB connections      | Appropriate for serverless: pool `max: 2` in production, `prepare: false` for the transaction pooler.                                                                                                                                                                         | `db/client.ts:30-33`                                   |
| Hosting/data limits | Not production-ready for paid traffic: Supabase Free is 500 MB DB, 5 GB egress, pauses after 1 week idle ([pricing](https://supabase.com/pricing)); the project already had an egress breach (context doc §26) and runs a keepalive workflow. Vercel Hobby is non-commercial. | `keepalive.yml`; context doc §26                       |
| Rate limiting       | Postgres upserts on every request. Fine at current traffic; at scale it competes with the primary workload. Plan 26 already gates Redis on owner decision.                                                                                                                    | `rate-limit/store.ts`; memory of Plan 26 WP-12         |
| Capacity evidence   | None for real traffic. Reports 03/04 used a local Postgres and a loopback deterministic LLM (`docs/Reports/03…md:26-35`), so "TTFVT 280 ms" measures the app overhead plus a simulated provider, not Gemini. The load-stress suite measures DB retrieval, not HTTP.           | Reports 03, 04; eval README                            |
| Observability       | Good structured logs, stage timers, Server-Timing. Missing standard GenAI spans and cost per answer.                                                                                                                                                                          | `lib/stage-timer.ts`; no `gen_ai.*` attributes in repo |
| Data licensing      | Not ready for commercial use (Reddit, YouTube transcripts, GSMArena scraping).                                                                                                                                                                                                | `ingest/adapters/*`; Reddit terms                      |
| Privacy             | IP hashing and PII-free logging rules are good. Sending user prompts to unpaid Gemini contradicts Google's "do not submit personal information" guidance for unpaid services.                                                                                                 | Gemini terms                                           |
| Security            | Least-privilege DB role, revoked RPC execute on metering functions, CSP report route. No issues found in the sampled code.                                                                                                                                                    | migration 0015; ADR 0022                               |

**Is the code scalable?** The stateless request path scales horizontally. The bottlenecks at
1,000× traffic would be, in order: LLM provider quota (free tier), Supabase Free egress and size,
Postgres-backed rate limiting and leases on a single small instance, and per-instance in-memory
caches that do not share state. None of these are code defects; they are tier choices with
known upgrade paths. The ingestion side is bounded by GitHub Actions cron reliability (Plan 30
found `*/5` crons delivered every 4–8 h on this repo) and source-site rate limits.

### 5.6 Maintainability and complexity

- 28 non-test source files exceed 500 lines; the largest is
  `src/app/internal/eval/_components/eval-client-view.tsx` at 2,290 lines (≈22k tokens).
- Internal tooling is a large share of the code: `src/services/internal` (5.4k LOC) +
  `src/app/internal/*` + `src/services/eval` (6.1k LOC) together rival the product core.
- Stray root files: `patch_docs.py` (a one-off script that rewrites the context doc),
  `test-db-parse.ts`, `test-schema.ts`, `run.mjs`.
- `legacy/` (30 MB) and `design/` are checked in; harmless to builds but noise for search.
- Optional Airflow orchestration (`orchestration/airflow`, ADR 0018) duplicates GitHub Actions
  scheduling for a one-person project.

### 5.7 What could have been done better, in one paragraph each

- **Retrieval:** treat parameters as hypotheses; build a 200–300-query labeled set first, then tune.
- **Scorecard:** pairwise comparisons within a price segment aggregated by Bradley–Terry, anchored
  where possible on objective measurements; confidence from evidence count and source agreement,
  not self-report.
- **Recommender:** typed feature extraction into the catalog; constraint satisfaction as the first
  metric; LLM only for interpretation and explanation.
- **LLM layer:** two providers maximum on the default path, explicit task enums, model changes
  gated by eval parity.
- **Docs:** short current-state docs plus append-only logs, instead of one 600 KB living document
  that every PR must edit.

---

## 6. Evaluation review

### 6.1 Inventory and verdict

| Suite / artifact                         | Data                                                 | What it measures                                                                                                                                   | Verdict                                                                              |
| ---------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `eval:ci-gate` (CI)                      | 156 templated queries, no labels                     | Nothing; output is a function of the loop index                                                                                                    | **Invalid.** Remove.                                                                 |
| `eval:rag:tuning`                        | Same                                                 | Nothing; synthetic hit patterns and a significance test on them                                                                                    | **Invalid.** Remove.                                                                 |
| "Benchmark" unit tests (§0 table)        | Hand-built cases                                     | That arithmetic on constants equals the constants                                                                                                  | **Invalid as metrics.** Keep only real behavioral assertions.                        |
| `recsys` suite                           | 30–45 authored personas with pre-filled requirements | Hard-constraint checks on returned picks (useful); NDCG/MRR on labels derived from the ranker's own signals (circular, admitted in the eval guide) | **Partly valid.** Keep constraint checks; drop self-derived NDCG.                    |
| `rag` suite                              | 20 answerable authored questions                     | Citation ID validity, lexical overlap, numeric strings                                                                                             | **Proxy only**, as the guide states. n = 20 gives a 95% CI of roughly ±17 pp at 80%. |
| Unanswerable set                         | 10 authored cases                                    | Not executed                                                                                                                                       | **Missing** abstention evaluation.                                                   |
| `multi-turn` suite                       | 15 trajectories, 37 turns                            | Annotated slot JGA, retention, reset                                                                                                               | **Useful regression test**; small and authored by the builder.                       |
| `load-stress`                            | One phone, deterministic embedder                    | DB retrieval latency under concurrency                                                                                                             | **Valid for its boundary** (not HTTP, not provider).                                 |
| Campaign harness + blinded review export | Live pilot ≤20 generations                           | Real outputs for human review                                                                                                                      | **The best piece of eval engineering in the repo.** Under-used.                      |
| `eval:retrieval` (optional CI job)       | One seeded chunk                                     | Smoke test that retrieval runs                                                                                                                     | Valid smoke test.                                                                    |

### 6.2 Are the right metrics measured on the right data?

**No, for four structural reasons:**

1. **No independent ground truth.** Retrieval has no chunk-level relevance labels; Q&A
   `referenceFacts` are topic keywords ("battery capacity"), not facts with values; recommender
   relevance is derived from the ranker's own scores. You cannot measure correctness without
   something to be correct against.
2. **The most failure-prone components are bypassed.** Requirement extraction is skipped by
   pre-filled personas; scorecard generation has no eval at all; abstention is not executed.
3. **Sample sizes cannot detect realistic improvements.** With 20 cases, a measured 80% has a 95%
   Wilson interval of about 58%–92%. Detecting a 5-point change needs on the order of 250 cases per
   arm for a ±5 pp interval at 80% (n ≈ 1.96² × 0.8 × 0.2 / 0.05² ≈ 246).
4. **Templated queries do not resemble users.** The 156-query set is 13 phones × 12 category
   templates. Real users ask comparative, vague, regional and multi-constraint questions; the
   system's logs (`chat_queries`, `recommendation_turns`) are the right seed.

### 6.3 What should be measured instead

| Component              | Primary metric(s)                                                                                                                                                              | Data needed                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Retrieval              | Recall@k and nDCG@k on graded chunk labels; per-retriever ablation (vector, FTS, fused); FTS hit rate                                                                          | 250–300 queries (real + authored), UMBRELA-style LLM labels over pooled candidates, human adjudication of a 20–25% sample, κ reported |
| Grounded answers       | Citation precision/recall (ALCE-style), nugget recall, unsupported-claim rate via a calibrated judge                                                                           | Nuggets per question (3–6), judge validated on ~100 human-labeled answers                                                             |
| Abstention             | Precision/recall of abstain on answerable vs unanswerable; false-abstain rate                                                                                                  | ≥100 unanswerable/trap questions per phone segment                                                                                    |
| Numeric accuracy       | Exact match of numeric claims against catalog spec fields                                                                                                                      | Spec table (already in DB)                                                                                                            |
| Requirement extraction | Slot-level precision/recall/F1 from raw user text                                                                                                                              | 150+ raw messages with gold `UserRequirements`                                                                                        |
| Recommender            | Hard-constraint satisfaction rate (must be ~100%), feasible-but-empty rate, blinded pairwise preference vs baselines (price-sorted, "ask a general chatbot"), catalog coverage | Persona set with raw text; 2–3 human raters on a sample                                                                               |
| Scorecard              | Test-retest stability (score SD across reruns), inter-model agreement, rank correlation with objective proxies where they exist                                                | Re-run budget; external measured data used under its license                                                                          |
| Multi-turn             | Slot retention and mutation responsiveness on real trajectories; simulator results only with leakage controls                                                                  | Logged sessions (anonymized) + simulator                                                                                              |
| Operations             | Real p50/p95 TTFT and total latency per route with the real provider, cost per answered query, cache hit rate                                                                  | Production traces with GenAI spans                                                                                                    |

**How the evals should adapt over time:** version and hash every dataset (the campaign harness
already does this); keep a frozen held-out test split that tuning never touches; add a nightly,
budget-capped job that samples production traces, auto-judges them, and queues disagreements and
new failure types for human review; promote reviewed cases into the dev set each month. This is the
standard "eval flywheel", and the repo already has most of the plumbing (run storage, blinded
review import).

### 6.4 The scorecard needs special attention

The recommender ranks phones by weighted sums of per-aspect scores. Each score is produced by one
LLM call that sees only that phone's passages and outputs an absolute 0–10 number and a
self-reported confidence (`scorecard/agent.ts:195-202`). Three known weaknesses compound:
absolute LLM ratings are less stable and less comparable than pairwise judgments; scores for
different phones are produced in separate contexts with different evidence volumes; and the
shrinkage weight uses the model's own confidence. Nothing in the repo measures whether "camera 8.4"
for one phone and "camera 7.9" for another reflects a real difference. Plan 35 WP-14 measures this
first (cheap: rerun scores and compute variance; correlate battery scores with capacity and with
endurance measurements where licensing allows) before WP-25 changes the method.

---

## 7. Making the repo cheaper and faster for coding agents

### 7.1 Bottlenecks hit during this review (observed, not hypothetical)

1. **The 600 KB context document.** `docs/RECSY_V2_PROJECT_CONTEXT.md` is 603,803 bytes, about
   133,000 tokens with the `o200k` tokenizer. It is referenced from 21 files as the source of truth,
   and §24.1 requires every PR to edit §6, §22, §23 and §25. Reading it whole would consume most of
   a 200k-token window; I had to page through it with offsets and `grep -n '^## '`.
2. **The context doc contradicts the code and itself.** §17 claims measured results that the eval
   guide calls indefensible (§0). §17.1 names an unused gateway as the live router (F-L1). An agent
   that trusts docs will build on false premises; an agent that distrusts them must verify
   everything, which costs more tokens.
3. **Mojibake and very wide tables.** The file mixes encodings (for example `â€"` for an em dash,
   `âœ“` for a check mark), and §6 has single table cells over 2 KB long. Both waste tokens and make
   line-oriented tools (`sed -n`, `cut`) awkward.
4. **Churn hotspot.** 77 of 210 commits since 2026-09-01 touched the context doc (37%), which also
   makes it a merge-conflict magnet for parallel agent branches.
5. **37 plans with no index or status.** Numbering has gaps and duplicates (two files start with
   "20."; no 30 or 33 in the repo); several "Ready for implementation" plans are already shipped and
   others are partly shipped. Finding "what is current" required cross-checking code.
6. **Duplicate concepts.** Two LLM gateways, two eval stacks (honest campaign harness vs simulated
   scripts), lexical code named "NLI".
7. **Large files.** 28 non-test files over 500 lines; reading `eval-client-view.tsx` costs ~22k
   tokens.

What was _not_ a bottleneck: code search. Names are consistent, services are split by domain,
`rg` found every symbol on the first try, and the test suite is fast (35 s for 1,485 tests).

### 7.2 What the evidence says about the popular remedies

| Remedy                      | Best available evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Read for RECSY                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **AGENTS.md / CLAUDE.md**   | Two 2026 studies disagree in a useful way. Gloaguen et al. (ETH, arXiv 2602.11988, ICLR 2026 workshop): across agents and models, context files did **not** improve SWE-bench-style success and **raised cost by >20%**; instructions were followed, but repository overviews did not help. Lulla et al. (arXiv 2601.20404, ICSE JAWs 2026): on 124 PRs in 10 repos, AGENTS.md cut **median runtime 28.6%** and **median output tokens 16.6%**, but **median total tokens changed by −1.3%** and correctness was not evaluated. | Expect small, real gains only from short, non-obvious, rule-style content (commands, invariants, "where to change X"). Overviews are waste. |
| **Vendor guidance**         | Claude Code loads CLAUDE.md in every session; keep it to facts needed every session; target under ~200 lines ([Claude Code memory docs](https://code.claude.com/docs/en/memory)).                                                                                                                                                                                                                                                                                                                                               | Same conclusion: short and specific.                                                                                                        |
| **Code graphs in research** | RepoGraph (ICLR 2025, arXiv 2410.14684) improved SWE-bench Lite resolve rates, e.g. SWE-agent 32.3% → 35.0%, on repositories averaging ~438k lines; LocAgent (ACL 2025) improved localization with a graph-guided agent.                                                                                                                                                                                                                                                                                                        | Gains are a few points of success on large, unfamiliar Python repos, with purpose-built agents.                                             |
| **Graphify (tool)**         | README claims "71.5x fewer tokens per query vs reading the raw files" on a 52-file mixed corpus; its own table shows ~1x on a 6-file code corpus ([graphify README](https://github.com/Graphify-Labs/graphify)). The baseline is reading every file, which coding agents do not do. Community benchmarks posted on Reddit report the 60–90% claims not holding up (one reports ~20–30% at best and low tool adoption by Claude Code); these are anecdotal, single-author tests.                                                 | No end-to-end task-success evidence. Not recommended now.                                                                                   |
| **Long context in general** | Context rot (Chroma, 2025): degradation with input length across 18 models.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Strong argument for removing the 133k-token doc from the default reading path.                                                              |

### 7.3 Honest recommendation

For this repo and your typical tasks (add a feature, update a subsystem, optimize), **the largest,
most certain saving is subtractive: stop making agents read and edit the 133k-token context doc.**
That saving is arithmetic, not a claim from a vendor: any task where an agent reads the doc pays
~133k input tokens (more if it rereads after compaction), and any task that must append to §22/§23
pays to load the region it edits plus conflict resolution. Replace it with:

1. A root `AGENTS.md` of ≤150 lines (with `CLAUDE.md` importing it): exact commands, the 10–15
   non-obvious invariants (env access only via `src/env.ts`, migrations via Drizzle journal, metering
   lease contract, no live DB in unit tests, prettier on Markdown), and a "where to change what"
   table for the 8–10 most common tasks. No architecture essay.
2. A ≤15k-token `docs/CURRENT_STATE.md` (what is shipped, what is not, known limitations), with the
   change log and issues log moved to append-only per-quarter files that agents do not need to read.
3. Short `README.md` files only in the six core service folders (retrieval, chat, recommender,
   scorecard, ingest, llm), each listing entry points, invariants and the tests to run.
4. `docs/ImplementationPlans/INDEX.md` with one status line per plan.

**Expected gain, stated honestly:** the literature supports modest effects from the AGENTS.md
itself (somewhere between "no improvement and +20% cost" and "−29% median runtime, roughly equal
total tokens"). The doc split avoids a known, large, per-task cost whenever an agent would otherwise
read the context doc; I cannot give a percentage without measuring your actual sessions. **A
knowledge graph (graphify or similar) is not worth it here:** the repo is about 115k lines of
consistently named TypeScript where `rg` and the type checker already localize changes quickly, the
best published graph gains are a few points of success on much larger repos, and the graph would
be one more artifact to keep in sync. Plan 35 WP-55 defines a small A/B measurement (8 representative
tasks, with and without the changes, recording tokens, wall time and pass/fail) so the decision
rests on your data.

---

## 8. Sources

Repository evidence is cited inline by path and line. External sources:

- Fortune, "Amazon says its AI shopping assistant Rufus…", 2025-11-02. https://fortune.com/2025/11/02/amazon-rufus-ai-shopping-assistant-chatbot-10-billion-sales-monetization/
- PPC Land, "Amazon's AI shopping assistant drove $12 billion in sales for 2025", 2026-02-07. https://ppc.land/amazons-ai-shopping-assistant-drove-12-billion-in-sales-for-2025/
- The Verge, "ChatGPT shopping research builds you a buyer's guide", Nov 2025. https://www.theverge.com/news/828326/chatgpt-shopping-research-chatgpt-buyers-guide
- Google, "Let AI do the hard parts of your holiday shopping". https://blog.google/products-and-platforms/products/shopping/agentic-checkout-holiday-ai-shopping/
- TechCrunch, 2025-11-13. https://techcrunch.com/2025/11/13/google-expands-ai-shopping-with-conversational-search-agentic-checkout-and-an-ai-that-calls-stores-for-you/
- eWeek, Perplexity + PayPal shopping. https://www.eweek.com/news/perplexity-paypal-ai-shopping/
- Adobe, generative AI traffic to retail (2025-08-21). https://business.adobe.com/blog/generative-ai-powered-shopping-rises-with-traffic-to-retail-sites
- Adobe, AI traffic revenue per visit. https://business.adobe.com/blog/ai-traffic-higher-revenue-per-visit-retail-holiday
- WMAR / Ryder study. https://www.wmar2news.com/science-and-tech/artificial-intelligence/64-percent-of-online-shoppers-are-using-ai-to-help-find-products-study-shows
- KS&R via PR Newswire. https://www.prnewswire.com/news-releases/generative-ai-perceptions-report-shows-49-of-consumers-are-unlikely-to-purchase-generative-ai-enabled-products-and-just-15-say-they-are-likely-to-buy-one-302302550.html
- Opus Research on UCP, 2026-01-15. https://opusresearch.net/2026/01/15/googles-universal-commerce-protocol-and-the-race-to-wire-agentic-shopping/
- MCP specification changelog 2026-07-28. https://modelcontextprotocol.io/specification/2026-07-28/changelog
- Vercel Terms §4 Hobby. https://vercel.com/legal/terms#4-hobby-plan
- Supabase pricing. https://supabase.com/pricing
- Gemini API Additional Terms. https://aistudio.google.com/docs/terms
- Google APIs Terms of Service. https://developers.google.com/terms
- Reddit Data API Terms. https://redditinc.com/policies/data-api-terms
- Gloaguen et al., "Evaluating AGENTS.md", arXiv 2602.11988. https://arxiv.org/abs/2602.11988
- Lulla et al., "On the Impact of AGENTS.md Files on the Efficiency of AI Coding Agents", arXiv 2601.20404. https://arxiv.org/html/2601.20404v2
- Claude Code memory docs. https://code.claude.com/docs/en/memory
- Ouyang et al., RepoGraph, ICLR 2025, arXiv 2410.14684. https://arxiv.org/abs/2410.14684
- Chen et al., LocAgent, ACL 2025. https://github.com/gersteinlab/LocAgent
- Graphify README. https://github.com/Graphify-Labs/graphify
- Chroma, "Context Rot", 2025. https://www.trychroma.com/research/context-rot
- TREC 2024 RAG evaluation overview. https://trec-rag.github.io/annoucements/evaluation/ ; AutoNuggetizer arXiv 2411.09607
- Zhu et al., LLM user simulator limitations, arXiv 2403.16416. https://arxiv.org/abs/2403.16416
- Bernard et al., CRS evaluation practices, arXiv 2510.05624. https://arxiv.org/pdf/2510.05624
- He et al., LLMs as zero-shot conversational recommenders, arXiv 2308.10053.
- Gao et al., ALCE, arXiv 2305.14627.
- Kumar & Lakkaraju, product visibility manipulation, arXiv 2404.07981.
- Aggarwal et al., GEO, arXiv 2311.09735.
- Anthropic, "Introducing Contextual Retrieval", Sep 2024.
- Datadog, LLM-as-a-judge overview. https://www.datadoghq.com/knowledge-center/llm-as-a-judge/
- OpenTelemetry GenAI observability. https://opentelemetry.io/blog/2026/genai-observability/
