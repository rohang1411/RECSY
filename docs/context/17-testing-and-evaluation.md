## 17. Testing & Evaluation Strategy

The operational source of truth for the evaluation harness, commands, dataset coverage, limitations, and current blockers is [the evaluation operator guide](../eval/README.md). The [implementation and evidence plan](../ImplementationPlans/20.%20evaluation-validity-and-operations-repair.md) records the release gates. Results from the deterministic provider or authored fixtures are development evidence only; they are not independent product-quality or production-readiness scores.

| Check                    | Command or surface                                                        | Actual boundary                                                                            |
| ------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Code checks              | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`                  | Code and unit behavior; not product accuracy                                               |
| Existing browser tests   | `pnpm e2e`                                                                | Checked-in Playwright flows; inspect each test for mocked paths                            |
| Evaluation preflight     | `pnpm eval:check --suite=<suite> --sample=<quick or full>`                | Fixture structure, live schema, catalog and corpus prerequisites                           |
| Recommender regression   | `pnpm eval:benchmark --suite=recsys --track=stub`                         | In-memory ranker with live DB catalog and 30 authored personas                             |
| Grounded Q&A regression  | `pnpm eval:benchmark --suite=rag --track=stub or live`                    | Retrieval plus generation on 20 authored answerable queries; lexical citation proxies only |
| Conversation regression  | `pnpm eval:benchmark --suite=multi-turn --track=stub or live`             | Annotated dialogue slots on 15 trajectories / 37 turns                                     |
| Retrieval load probe     | `pnpm eval:benchmark --suite=load-stress --track=stub --vus=5 --total=25` | Concurrent DB retrieval, not HTTP API capacity                                             |
| Portal and stored report | `/internal/eval`, `pnpm eval:report --id=<run-id>`                        | Run provenance, progress, per-case results and errors                                      |

`all` runs recommender, Q&A and multi-turn suites, but not load-stress. There is no `pnpm eval:stress` script and no `--suite=ablation` implementation in this checkout. Historical sections below describe prior intent and must not be read as currently validated results.

### Dataset and metric validity

The 30 recommendation personas, 20 answerable Q&A cases, 10 quarantined unanswerable cases, and 15 conversation trajectories are authored fixtures in `fixtures/eval/`. Their counts are verified by preflight, but their relevance labels and source facts have not been independently adjudicated. The unanswerable file is validated and fingerprinted but is not an executed abstention suite. A perfect dataset is not a meaningful guarantee; source review, adjudication, leakage control, versioning, and coverage analysis remain open.

The ranking NDCG@3/MRR labels are derived from the production MAUT scoring signals and therefore measure agreement with the ranker rather than independent shopper relevance. The product returns at most three picks, so NDCG@5 is inapplicable. Budget and dealbreaker checks evaluate actual returned picks; missing prices and empty results fail answerable cases. The impossible foldable case explicitly expects no result and is excluded from ranking/CSR denominators. Dialogue JGA is binary for annotated slots only; slot accuracy is separate. Immediate mutation responsiveness, refine F1, retention, and reset checks are reported only when eligible annotated turns exist; a zero denominator is unavailable, not a perfect score or a one-turn latency. Q&A citation-ID validity, lexical overlap, and numeric string checks cannot establish sentence-level factual entailment, ALCE equivalence, fully supported answer rate, or appropriate abstention. Do not treat these proxy scores as production quality guarantees.

The portal and CLI record fixture hashes, catalog fingerprint/count, code commit and dirty-tree status, selected provider/model, sample, run status, failures, and measurement boundary. Stub and live tracks are explicit. Q&A reports vector/FTS hit coverage and distinguishes cache hits from uncached generation calls; current-run token totals appear only when the provider reports usage for every uncached call. Cached historical usage is not current-run spend, and there is no assumed monetary cost. The load probe counts completed attempts, success goodput, errors and retrieval-stage latency. It does not measure HTTP capacity, event-loop lag, or database-pool saturation.

### Connected-database status on 2026-10-05 (historical)

Preflight found 74 active US phones. Full Q&A coverage is blocked: `cmf-phone-1` is absent and four fixture phones (`nothing-phone-2a`, `google-pixel-8a`, `oneplus-open`, `samsung-galaxy-s24`) have no chunks. The first five Q&A cases pass the quick _prerequisite_ check only. The connected `recommendation_sessions` table requires `client_id`, which this checkout's session writer and migrations do not supply; multi-turn and `all` are blocked before execution, and the recommendation API needs schema/code reconciliation.

### Production evaluation follow-up on 2026-10-06

The original applied migration 0009, client models and atomic owner/session writer were restored; the migration hash matches the live journal. Session context and turn persistence now share a row-locked transaction. A fresh logical schema built from migrations supports the actual HTTP flows; this shares the existing database host and is not independent production capacity. Corpus and full catalog/vector snapshot replay are recorded with hashes. The old full Q&A coverage blockers above remain and must not be silently omitted.

Current evidence: 21/21 controlled HTTP functional/fault checks; 80 files / 499 unit tests passed; authored deterministic multi-turn checks 14/15, with the remaining fixture expecting a recommendation despite unverifiable hard exclusions. The full authored ranker fixture returns 5/30, exposing both unsupported hard-feature labels and the product's limited verifiable feature coverage. Four stored false USB assertions were verified against Apple specifications and are excluded by local hybrid retrieval before fusion, with exclusions shown in traces. The issue ledger is explicit and not an exhaustive truth classifier. The review rubric v2 separates factual correctness from citation support and requires date/device/region adjudication; historical Call Notes behavior differs from current Google instructions. The live six-question diagnostic pilot stopped on a provider 429 after three of eighteen planned variant outcomes. Review labels were received and imported on 2026-10-07; the review is AI-assisted and user-verified; sp03's rejection was clarified as historical/current behavior mismatch and needs candidate time-scope remediation (see [review adjudication](../eval/REVIEW_ADJUDICATION_2026-10-07.md)); **no fully-supported-answer percentage, held-out benchmark claim, hybrid improvement or production-readiness claim is established**. The deployed evaluation-history API was publicly readable and malformed JSON still returned 500; local fixes need publication and deployed verification. See [the detailed evidence report](../eval/PRODUCTION_CAMPAIGN_2026-10-06.md), [campaign plan](../ImplementationPlans/21.%20production-evaluation-campaign.md), and [operator workflow](../eval/README.md) for measured load results, review steps and outstanding gates.

Historical 2026-10-05 component evidence: an earlier in-memory recommender run passed 30/30 authored cases before the stricter verified-feature coverage gate; the current full run is 5/30 as recorded above. The earlier score does not describe current behavior or independent shopper relevance. A five-case live Q&A probe required semantic review on all five cases; FTS returned no chunks while vector retrieval did. An unjudged FTS fallback experiment was reverted because extra hits did not establish better relevance. Separate 25-attempt DB retrieval probes at one and five workers were not API load tests. The 2026-10-06 controlled HTTP campaign now records 780 arrivals, 745 admitted requests, 35 generator drops, and failed baseline/burst latency objectives; it uses a fixture provider and does not establish live-provider production capacity. Full live quality, reviewed held-out results and production readiness remain unestablished. Exact current results and limitations are in [the evidence report](../eval/PRODUCTION_CAMPAIGN_2026-10-06.md).

### Removed: unmeasured evaluation claims (Plan 35 WP-01)

This section used to report Recall@8, nDCG@3, hallucination-rate, constraint-retention, token-spend and latency figures. None of them came from a measurement of RECSY. They were produced by loop-index formulas, constants and assertions on constants, so they were removed together with the code that generated them (`scripts/ci-retrieval-gate.ts`, `scripts/eval-rag-tuning.ts`, the synthetic ablation runner and its internal API, and five constant-asserting tests). See `docs/Reports/07_RECSY_AUDIT_REPORT_2026-12-02.md` and `docs/ImplementationPlans/35. evidence-first-evals-quality-and-modernization-plan.md`. The original text, clearly labeled as fabricated and unmeasured, is preserved in `docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md`. Until the Plan 35 Phase 1 harnesses produce stored runs, every retrieval, answer-quality and latency number for RECSY is **not measured**.

#### MCP server (retained from the removed section; no metrics)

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

### Conventions

Tests sit next to the unit under test. Unit tests verify encoded behavior; they do not replace end-to-end product checks or a human-reviewed held-out benchmark. Review the actual evidence ledger and per-case traces before publishing any numerical claim.
