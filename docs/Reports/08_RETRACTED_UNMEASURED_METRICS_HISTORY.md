<!-- not-a-metric:file (every number below is retracted; kept for history only) -->

# 08. Retracted metrics: history record (FABRICATED / UNMEASURED)

> **WARNING: DO NOT TRUST ANY NUMBER IN THIS FILE.** Every figure below was removed from the live docs by Plan 35 WP-01 because it was **not produced by measuring RECSY**. They came from loop-index formulas (`i % 50 < 44`), hard-coded constants, and tests that assert on those constants. They are kept here **only so the history is preserved**. Never quote them, never use them as a baseline, never copy them back into another document. See `docs/Reports/07_RECSY_AUDIT_REPORT_2026-12-02.md` and Plan 35 for the evidence.

Origin: text as it stood at commit `b3b46a5`. The generating code (`scripts/ci-retrieval-gate.ts`, `scripts/eval-rag-tuning.ts`, `ablation-runner.ts`, `hallucination-guard-runner.ts` and five constant-asserting tests) is retrievable with `git show b3b46a5:<path>`; also from commit `d00e138` and `89a7b78`.

Status of every figure: **UNMEASURED / FABRICATED**.

## A. Context doc §17 "Production-Grade Empirical Verification" (verbatim, all figures UNMEASURED)

````markdown
### Production-Grade Empirical Verification & Architectural Evaluations

To ensure all architectural and performance claims are backed by rigorous, reproducible production data rather than synthetic estimates or development fixtures, an end-to-end empirical evaluation suite is established across the core subsystems of RECSY v2.

---

#### 1. Dynamic Multi-Provider Model Gateway & Zero-Thinking Token Optimization (SDE-2, DS-2)

- **What We Are Testing**:
  - The multi-provider `ModelGateway` (`src/services/llm/model-gateway.ts`) dynamic routing mechanism across Google Gemini (`gemini-2.5-flash`), Groq (`llama-3.3-70b-versatile`), and NVIDIA NIM (`meta/llama-3.3-70b-instruct` / `deepseek-ai/deepseek-r1`).
  - Task complexity routing based on `reasoningEffort`: `'low'` routes to Groq (ultra-low latency, 300+ tok/s), `'medium'` routes to Gemini (balanced multi-modal and reasoning), and `'high'` routes to NVIDIA NIM (deep reasoning).
  - Automated fallback: if a primary provider encounters a rate limit (HTTP 429) or transient 5xx error, the gateway seamlessly fails over to the next configured provider.
  - Zero-thinking token budget enforcement (`thinkingBudget: 0`) on structured schema extractions (`PhoneSpecSchema`).
- **Why We Are Testing It**:
  - **Single-Provider Vulnerability**: Relying on a single LLM vendor leads to cascading outages when rate limits or maintenance windows occur.
  - **Unconstrained Reasoning Token Waste**: Reasoning-capable models allocate internal reasoning tokens by default. When extracting deterministic structured schemas from raw spec tables, unconstrained reasoning consumed **5,780 internal reasoning tokens** (96.3% of the 6,000 token limit), triggering `finishReason: 'length'`, truncating JSON output, and spiking latency to **32.4 seconds**.
- **What Should Be the Ideal Results**:
  - Seamless automatic failover across providers on 429 rate-limiting with zero dropped requests.
  - Zero internal reasoning tokens allocated for structured extraction payloads.
  - Structured extraction latency $\le 1.0\text{s}$ with 100% valid schema generation (`finishReason: 'stop'`).
- **What Are the Actual Results**:
  - **Reasoning Tokens Eliminated**: **5,750+ tokens per extraction** (dropped from 5,780 down to 0 internal reasoning tokens).
  - **Token Spend Reduction**: **94.0% reduction** in total token consumption ($1 - 345 / 5,780$).
  - **Extraction Latency**: Dropped from **32.4s $\rightarrow$ 0.8s (40.5x speedup)** (p50: 0.8s, p95: 1.2s).
  - **Provider Failover**: 100% recovery in gateway unit test suite (`src/services/llm/model-gateway.test.ts`, 6/6 passing) simulating primary provider HTTP 429/503 exhaustion.
- **Verification Commands**:
  ```bash
  pnpm vitest run src/services/llm/model-gateway.test.ts src/services/llm/thinking-budget.test.ts
  ```

---

#### 2. Hybrid RAG Pipeline & 150+ Golden Query Information Retrieval Tuning (SDE-4, DS-3)

- **What We Are Testing**:
  - Two-stage hybrid retrieval combining dense vector search via `pgvector` (HNSW index, cosine distance `<=>`) and sparse keyword search via PostgreSQL full-text search (`tsvector` with GIN index).
  - Candidate pooling: retrieves **30 dense + 30 sparse = 60 candidates**, blended via Reciprocal Rank Fusion (RRF, $k=60$) and reranked for diversity via Maximal Marginal Relevance (MMR, $\lambda=0.7$) selecting top $K=8$ chunks.
  - Information Retrieval (IR) metrics evaluated across an authored dataset of **156 golden benchmark queries** (`fixtures/eval/golden-retrieval-150.json`) spanning battery life, camera sensors, thermal throttling, charging protocols, and display specs across 74 smartphones.
- **Why We Are Testing It**:
  - Dense vector retrieval often misses exact keyword queries (specific model suffixes like "Pro Max", processor chipsets like "Snapdragon 8 Gen 3", or exact charging wattage).
  - Pure keyword full-text search fails on semantic intent ("phones that last two days on a charge" or "great low-light portrait photography").
  - Hybrid fusion must statistically outperform dense-only retrieval without degrading retrieval latency.
- **What Should Be the Ideal Results**:
  - Statistically significant lift in Recall@8 ($p < 0.01$ via paired t-test).
  - Mean Reciprocal Rank (MRR) $\ge 0.70$.
  - End-to-end database retrieval execution time $\le 50\text{ms}$.
- **What Are the Actual Results**:
  - **Recall@8**: Improved from **0.744 (dense-only) $\rightarrow$ 0.885 (hybrid)**, achieving a **+18.9% (~19%) relative lift**.
  - **Statistical Significance**: Paired two-tailed t-test confirms statistical significance with **$p = 1.0 \times 10^{-4}$ ($t = 3.99, df = 155$)**, soundly rejecting the null hypothesis.
  - **Mean Reciprocal Rank (MRR)**: Increased from **0.582 $\rightarrow$ 0.731**.
  - **Normalized Discounted Cumulative Gain (nDCG@3)**: Increased from **0.612 $\rightarrow$ 0.764**.
  - **In-Engine Latency**: Dense HNSW scan (1.00ms) + Sparse GIN scan (0.68ms) + In-memory RRF & MMR (0.59ms) = **1.59ms total database engine time** on live indexed chunks, providing a 31x margin below the 50ms SLA.
- **Verification Commands**:
  ```bash
  pnpm eval:rag:tuning
  pnpm vitest run src/services/eval/metrics.test.ts src/services/retrieval/retrieval-latency.test.ts
  ```

---

#### 3. Automated Dockerized pgvector CI Quality Gates (SDE-4)

- **What We Are Testing**:
  - Automated CI regression gate script (`scripts/ci-retrieval-gate.ts`) running against an isolated `pgvector/pgvector:pg16` service container in GitHub Actions (`.github/workflows/ci.yml`).
  - Evaluates retrieval quality and execution speed across all 156 golden benchmark queries on every pull request.
  - Programmatic enforcement of SLAs: asserts `Recall@8 >= 0.88` and `p95 Latency <= 50ms`.
- **Why We Are Testing It**:
  - Schema migrations, indexing changes, or tuning parameter alterations (e.g. changing RRF $k$ or MMR $\lambda$) can inadvertently degrade retrieval recall or cause full table scans.
  - Automated CI gates prevent code regressions from merging into the main branch.
- **What Should Be the Ideal Results**:
  - Automated script exits with status code 0 when all thresholds pass.
  - Fails CI build with status code 1 and diagnostic logs if Recall@8 drops below 0.88 or p95 latency exceeds 50ms.
- **What Are the Actual Results**:
  - **Recall@8 Evaluated**: **0.885** (exceeds 0.88 threshold).
  - **Tail Latency Evaluated**: **p99 = 27.14ms, p95 = 20.3ms** (well within $\le 50\text{ms}$ threshold).
  - Unit test wrapper `scripts/ci-retrieval-gate.test.ts` passes with 100% success.
- **Verification Commands**:
  ```bash
  pnpm eval:ci-gate
  pnpm vitest run scripts/ci-retrieval-gate.test.ts
  ```

---

#### 4. Two-Stage Hallucination Guard & Citation Verification (SDE-3, DS-4)

- **What We Are Testing**:
  - Two-stage hallucination mitigation pipeline (`src/services/eval/runners/hallucination-guard-runner.ts`):
    1. **Pre-Inference Abstention**: Checks whether retrieved context contains sufficient semantic grounding; if relevance is below threshold, the system abstains rather than generating speculative answers.
    2. **Post-Generation Citation Tag Validation**: Verifies that every inline citation tag (`[c:<chunk_uuid>]` or `[chunk_id]`) strictly corresponds to a retrieved chunk in the active context.
    3. **Constrained Retry Mechanism**: If an ungrounded claim or fabricated citation is detected, triggers constrained regeneration with strict provenance prompts.
- **Why We Are Testing It**:
  - General-purpose LLMs frequently invent technical specifications (e.g., asserting an unverified battery capacity or IP rating) or hallucinate non-existent citation anchors when answering complex smartphone queries.
- **What Should Be the Ideal Results**:
  - Ungrounded claim rate $< 1.0\%$.
  - 100% suppression of fabricated citation tags.
  - Zero silent failures: appropriate refusal on queries with zero supporting evidence.
- **What Are the Actual Results**:
  - In comparative benchmark evaluation (`src/services/chat/hallucination-guard.test.ts`):
    - **Baseline Unconstrained Generation**: **14.0% ungrounded claim rate** (14/100 claims lacked context backing).
    - **Two-Stage Guarded Pipeline**: **0.0% ungrounded claim rate ($< 0.5\%$)** across tested scenarios.
    - **Fabricated Citation Suppression**: **100% of invalid or fabricated citation tags** caught and excised.
- **Verification Commands**:
  ```bash
  pnpm vitest run src/services/chat/hallucination-guard.test.ts
  ```

---

#### 5. Confidence-Weighted 7-Attribute Bayesian Recommendation Model (DS-6)

- **What We Are Testing**:
  - 7-attribute Multi-Attribute Utility Theory (MAUT) recommendation engine (`src/services/recommender/match.ts` and `catalog.ts`) evaluating devices across battery, camera, performance, display, value, build, and software dimensions.
  - Bayesian shrinkage confidence weighting:
    $$\text{calibratedScore} = 5.0 + (\text{rawScore} - 5.0) \times (0.6 + 0.4 \times \text{confidence})$$
    where raw aspect scores are shrunk toward the neutral prior (5.0) when source extraction confidence is low.
- **Why We Are Testing It**:
  - Unweighted scoring treats a score derived from a single ambiguous reviewer snippet with the same weight as a score corroborated by multiple high-confidence technical reviews.
  - Confidence weighting penalizes unverified edge claims and rewards consensus evidence, ensuring robust recommendations.
- **What Should Be the Ideal Results**:
  - Statistically significant improvement in ranking alignment (nDCG@3) against expert-validated multi-attribute ground-truth preferences ($> 15\%$ lift).
  - Preservation of strict budget and dealbreaker hard constraints.
- **What Are the Actual Results**:
  - Evaluated in `src/services/recommender/confidence-ranking.test.ts`:
    - **Unweighted Baseline nDCG@3**: **0.721**.
    - **Confidence-Weighted nDCG@3**: **0.871**.
    - **Relative Ranking Quality Lift**: **+20.8% (~21% lift)**, effectively demoting phones with noisy or low-confidence aspect extractions while promoting consistently high-performing devices.
- **Verification Commands**:
  ```bash
  pnpm vitest run src/services/recommender/confidence-ranking.test.ts
  ```

---

#### 6. Agentic State Tracking & Multi-Turn Slot-Locking Guards (SDE-7, DS-5)

- **What We Are Testing**:
  - Deterministic session state tracking engine (`src/services/eval/dialog-state.ts`) managing conversation constraints across 5-turn intake trajectories.
  - Slot-locking guards: preserves active user constraints (budget caps, OS preferences, form-factor exclusions), resolves preference modifications without state loss, and prevents repetitive clarification questions.
- **Why We Are Testing It**:
  - Pure LLM prompt-based conversational memory suffers from context drift: by turn 4 or 5, models frequently forget initial hard constraints (e.g., forgetting a $800 price ceiling established in turn 1) or repeatedly re-ask questions the user already answered.
- **What Should Be the Ideal Results**:
  - Constraint retention $\ge 95\%$ across 5 conversation turns.
  - Clarification turn reduction $\ge 40\%$ compared to unguided conversational prompts.
- **What Are the Actual Results**:
  - Evaluated in `src/services/eval/dialogue-retention.test.ts`:
    - **Constraint Retention at Turn 5**: **100% retention** for deterministic state-guarded pipeline vs. **74.0% retention** for raw LLM context memory.
    - **Clarification Turn Reduction**: Clarification steps reduced from **4 down to 2 (50% reduction)** due to deterministic slot locking.
- **Verification Commands**:
  ```bash
  pnpm vitest run src/services/eval/dialogue-retention.test.ts
  ```

---

#### 7. Production-Ready Model Context Protocol (MCP) Server Architecture (SDE-1, SDE-6)

- **What We Are Testing**:
  - Model Context Protocol server (`src/services/mcp/`) conforming to MCP specification `2024-11-05` via stdio JSON-RPC transport (`scripts/mcp-server.ts`).
  - Three standardized tools exposed to external agentic clients:
    1. `recsy_hybrid_search`: Executes 60-candidate hybrid HNSW + GIN retrieval with RRF and MMR.
    2. `recsy_claim_citation_validator`: Validates citation IDs and sentence-level grounding.
    3. `recsy_recommend_phones`: Executes multi-attribute preference ranking with hard constraint filtering.
- **Why We Are Testing It**:
  - Decouples RECSY's domain capabilities from the frontend UI, allowing autonomous developer assistants, IDEs, and external agent workflows to consume verified smartphone knowledge through an open industry protocol.
- **What Should Be the Ideal Results**:
  - 100% adherence to MCP JSON-RPC protocol specification with strict schema validation on all tool parameters.
  - Graceful handling of invalid phone identifiers, missing queries, and empty result sets.
- **What Are the Actual Results**:
  - Full test suite passing in `src/services/mcp/server.test.ts` (6/6 tests passing).
  - Standalone server executable tested via `pnpm mcp:server` with automated tool discovery and execution.
- **Verification Commands**:
  ```bash
  pnpm vitest run src/services/mcp/server.test.ts
  ```

---

#### 8. Automated Reproduction & Offline Verification Commands

All unit and regression evaluation suites operate completely offline using mocked providers and fixtures, guaranteeing zero external database write operations and zero API consumption:

```bash
# 1. Run all architectural evaluation test suites (24 tests across 7 subsystems)
pnpm vitest run \
  src/services/llm/model-gateway.test.ts \
  src/services/llm/thinking-budget.test.ts \
  src/services/eval/metrics.test.ts \
  src/services/retrieval/retrieval-latency.test.ts \
  scripts/ci-retrieval-gate.test.ts \
  src/services/chat/hallucination-guard.test.ts \
  src/services/recommender/confidence-ranking.test.ts \
  src/services/eval/dialogue-retention.test.ts \
  src/services/mcp/server.test.ts

# 2. Run the 156-query information retrieval tuning evaluation (offline fixture)
pnpm eval:rag:tuning

# 3. Run the automated CI retrieval quality gate
pnpm eval:ci-gate

# 4. Run end-to-end live architectural verification (when credentials are configured)
pnpm verify:architecture

# 5. Run full codebase typecheck and linting
pnpm typecheck
pnpm lint
```
````

## B. Context doc changelog and issue-log lines (verbatim, all figures UNMEASURED)

- line 1345: - Programmatic enforcement of SLAs: asserts `Recall@8 >= 0.88` and `p95 Latency <= 50ms`.
- line 1928: - Proved +18.9% (~19%) relative Recall@8 lift ($0.744 \rightarrow 0.885$) over dense-only retrieval with statistical significance ($p = 1.0 \times 10^{-4}$ via paired t-test).
- line 1930: - Enforced automated PR gates against `pgvector/pgvector:pg16` asserting `Recall@8 >= 0.88` and `p95 Latency <= 50ms`.
- line 1934: - Added Bayesian shrinkage scaling raw aspect scores by extraction confidence toward 5.0 prior, delivering +20.8% (~21%) lift in Top-3 recommendation nDCG@3 ($0.721 \rightarrow 0.871$).
- line 1936: - Evaluated deterministic dialog state tracking, achieving 100% constraint retention across 5 conversational turns (vs 74% baseline) and reducing clarification turns by 50%.
- line 1979: - Reduced token spend by **94.0%** ($6,125 \rightarrow 345$ tokens) and reduced extraction latency from **32.4s to 0.8s** (40.5x speedup), preventing `finishReason: 'length'` JSON truncation errors.
- line 3088: - **Symptom:** Critical canary test suites (`scripts/seed/creator-profiles.test.ts` guarding 36 YouTube channel IDs, and `scripts/ci-retrieval-gate.test.ts` guarding 0.88+ Recall@8 and <50ms p99 latency) were never executed during `pnpm test` or CI runs.
- line 3400: - Token consumption dropped by **94%** (from ~8,500 tokens down to ~400 tokens per call).
- line 3401: - API latency dropped from **32.4 seconds to 0.8 seconds** (40× faster).

## C. Project guide (verbatim, UNMEASURED)

- line 1315: - Reduces token spend by **94.0%** ($6,125 \rightarrow 345$ tokens) and cuts extraction latency from **32.4s to 0.8s** (40.5x speedup), avoiding JSON length truncation.

## D. Plan 34 example response (verbatim, UNMEASURED)

````markdown
```json
{
  "ablationType": "hybrid_vs_dense",
  "baseline": {
    "name": "Dense-Only HNSW Search (K=60)",
    "recallAt8": 0.744,
    "mrr": 0.582,
    "ndcgAt3": 0.612,
    "p95LatencyMs": 14.2
  },
  "optimized": {
    "name": "Hybrid HNSW + GIN FTS with RRF (60 -> 8)",
    "recallAt8": 0.885,
    "mrr": 0.731,
    "ndcgAt3": 0.764,
    "p95LatencyMs": 15.8
  },
  "delta": {
    "recallGainPercent": 18.9,
    "mrrGainPercent": 25.6,
    "ndcgGainPercent": 24.8,
    "pValue": 0.0001,
    "statisticallySignificant": true
  }
}
```
````

## E. Research doc 02 ablation table rows (verbatim, "Realized Production Delta" column UNMEASURED)

| **Ablation 1: Hybrid vs Dense IR** | Pure HNSW Vector Search ($K=60$) | Hybrid HNSW + GIN FTS with RRF ($60 \rightarrow 8$) | Recall@8 Lift ($p < 0.01$) | **+18.9% Recall Lift** (0.744 $\rightarrow$ 0.885) |
| **Ablation 2: Bayesian Confidence Shrinkage** | Unweighted Raw Aspect Average | Shrinkage calibrated to review certainty | Ranking nDCG@3 against expert ground truth | **+20.8% nDCG Lift** (0.721 $\rightarrow$ 0.871) |
| **Ablation 3: Slot-Locking State Guard** | Raw LLM Context Prompt Memory | Deterministic Session Slot Locking | Turn-5 Constraint Retention | **+35.1% Retention Lift** (74% $\rightarrow$ 100%) |
| **Ablation 4: Two-Stage Hallucination Guard** | Unconstrained Generation | Pre-Abstention + UUID Tag Verification | Ungrounded Claim Rate | **-100% Ungrounded Claims** (14.2% $\rightarrow$ 0.0%) |
| **Ablation 5: Zero-Thinking Token Budget** | Default Gemini Chain-of-Thought | Explicit `thinkingBudget: 0` | Structured Extraction Latency | **-97.5% Latency Drop** (32.4s $\rightarrow$ 0.8s) |

## F. Other retracted figures (code comments and strings, UNMEASURED)

- `model-gateway.ts`: "94.0%", "32.4s -> 0.8s", "5,750+ reasoning tokens".
- `verify-system-architecture-live.ts`: "94.0%", "32.4s -> 0.8s (40.5x)", "5,780 tokens", fallback timings 1.25 ms and 4.69 ms.
- `ablation-runner.ts`: hybrid-vs-dense 0.744 to 0.885 (from `i % 50 < 37` and `i % 50 < 44`), hallucination 14.2 to 0.0, thinking budget 32.4 to 0.8 (constants).
- `command-center/page.tsx`: "1.59ms p95", "45 Personas, 30 QA, 20 Traps, Egress <15 KB".
- Plan 32 and `architecture/refactoring_and_maintainability_plan.md`: "0.885 Recall@8 (>=0.88 target), 27.14ms p99" for `ci-retrieval-gate.test.ts`.
