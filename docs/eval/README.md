# Evaluation operator guide (2026-10-06)

This guide describes the checked-in evaluator and current campaign. A passing stub or component run does **not** establish recommendation quality, answer truth, API capacity, or production readiness. Use [plan 21](../ImplementationPlans/21.%20production-evaluation-campaign.md) and the [executed evidence report](PRODUCTION_CAMPAIGN_2026-10-06.md) for current status; plan 20 preserves earlier findings.

## Complete local campaign

Requirements: Node 20+, pnpm, installed project dependencies and `.env.local` with the DB connection. Database privileges must permit a new `eval_` schema, migrations and catalog/corpus reads. The script copies catalog/corpus, not production sessions, queries or cache. It uses loopback ports 3100/3210 and fails with an explicit startup/log error if those ports or configuration are unavailable. Docker is not required. These schemas share the database host; runs are not physically isolated production capacity tests.

```powershell
# First preparation: create a fresh schema from migrations and copy catalog/corpus.
pnpm eval:campaign --new-stage
# Repeat complete HTTP functional/fault checks and the bounded load sweep.
pnpm eval:campaign --load
# Short workflow smoke check; not a load acceptance campaign.
pnpm eval:campaign --load --quick
# Keep the isolated portal available for inspection; Ctrl+C shuts down owned servers.
pnpm eval:campaign --serve-only
# Optional browser smoke (requires installed Chrome and a prepared campaign).
pnpm eval:portal:smoke
# Build first, then verify production access/error behavior locally without generation.
pnpm build
pnpm eval:production:smoke
```

The campaign starts a controlled provider automatically, checks actual API persistence and terminal stream events, restores injected DB/phone changes, saves per-case evidence and logs, and shuts down its owned process trees. It leaves the named schema and evidence artifacts for review. Tests do write synthetic clients/turns/chat records to that schema. A spike can fail; nonzero exit and the raw artifact are expected diagnostics, not a reason to erase failed attempts. Load schedules arrivals independently of response speed, counts drops, and checks stated local p95/error objectives. Code-content hashes and a final source-integrity check identify changes during execution. Keep load separate from builds, other benchmarks and code edits.

For the live source-backed candidate pilot:

```powershell
$stage = Get-Content output/eval/current-stage.json -Raw | ConvertFrom-Json
$env:DATABASE_SCHEMA = $stage.namespace
pnpm eval:quality                 # prepare only; no model requests
pnpm eval:quality --live          # capped diagnostic pilot
pnpm eval:review                  # build blinded HTML and review template
pnpm eval:review:import C:\path\to\exported-review.json
```

The capped pilot permits at most 20 actual generation requests and 12 embedding requests, SDK retries zero, at most two configured keys, and stops on the first quota 429. A previous quota stop blocks a casual rerun: verify reset in AI Studio before explicitly adding `--after-quota-reset`. Each execution is a separate artifact; do not combine runs from different code/model/corpus versions into one headline. The portal's historical live evaluator also uses transport caps (20 generation/40 embedding requests), so a full authored suite can stop before completion. Limits are conservative evaluation budgets, not an assertion about Google's account quotas. The actual 2026-10-06 pilot was interrupted by 429 after one successful answer; no further live calls are currently authorized by an assumed quota reset.

Open `http://127.0.0.1:3100/internal/eval` during `--serve-only`. **Load campaign evidence**, **Download blinded review**, and **Import review labels** use the local campaign artifacts. Review labels are checked against the exact run/result/corpus hashes and question/answer IDs; uncertain/missing labels remain unresolved. The small candidate pilot is ineligible for a production percentage even after review. Campaign artifacts are local and are unavailable on the deployed server unless a separate artifact-storage workflow is built; the portal reports that limitation.

Evidence is saved under `output/eval/<schema>/` and ignored by Git. Preserve its corpus, run manifests/results, HTTP evidence/logs, review HTML/labels and private variant map. Give the reviewer the HTML, not the private map or model scores. `pnpm eval:corpus` refreshes the source snapshot; `pnpm eval:corpus:audit` reports coverage, dates, model labels, vector fingerprint and planner statistics. None of these checks establish source truth. `pnpm eval:snapshot` exports the six complete catalog/corpus tables, including embedding bytes and spec/aspect data, without user/session/cache records. For replay on a new empty schema, use `pnpm eval:stage --empty`, then `pnpm eval:snapshot --restore=<absolute-snapshot-path>`; restoration verifies table hashes, refuses nonempty targets, inserts in one transaction and analyzes tables. Keep the prior stage pointer/artifacts before creating a new stage. On a stage with no corpus, ingest real verified sources before a positive quality benchmark; do not use seeded/stub documents as real product evidence.

## Run it

Review package version 2 uses randomized, persistent answer IDs and independently requires factual correctness and support by citations. Sources can contain false claims or outdated software behavior. Validate OEM specifications, device/region and dates where applicable; use uncertain when verification is incomplete. The four reviewed false USB passages listed in `fixtures/eval/source-quality-issues.json` are quarantined by local hybrid retrieval before fusion. This targeted policy is not an exhaustive corpus-truth classifier. The old live pilot remains immutable; do not imply its outputs used repairs made later. Use the current `review.html` and rubric v2 when returning labels; older exports lack the required truth decision.

1. Configure `.env.local` with the project database connection. For live generation, configure the model provider credentials as well. Start with `pnpm db:ping` if connectivity is uncertain.
2. Run `pnpm eval:check --suite=recsys --sample=full` (or `rag`, `multi-turn`, `load-stress`, `all`; `quick` selects the first five authored cases). The command validates fixture structure and IDs, checks live schema/catalog/corpus prerequisites, and fails before creating a run when they are missing.
3. Run `pnpm eval:benchmark --suite=recsys --sample=full --track=stub`. `--track=live` is available for `rag` and `multi-turn` only. Stub is the default and is a development check. A live run can spend provider quota and cannot be inferred from a stub run.
4. Inspect a stored run with `pnpm eval:report --id=<run-id>` or open `/internal/eval`, select a suite, sample, and provider track, click **Check readiness**, then run. `pnpm eval:benchmark --suite=load-stress --sample=quick --track=stub --vus=5 --total=25` is a bounded database retrieval probe. The separate `pnpm eval:load` entry point is also a component probe. Neither sends HTTP traffic to the product routes.

The portal reports preflight errors, run failures, nonpassing cases, and run provenance. For a retrieval probe it displays target chunk count, successful goodput, completed-attempt latency, stage p95 values, and error counts. The largest stage p95 is an investigation lead, not proof of a database bottleneck without server traces. Its history is stored in `benchmark_runs` and `benchmark_results`; an unavailable database produces an error rather than an empty-history success. In production, set `INTERNAL_DASHBOARD_ENABLED=true` and a strong `INTERNAL_EVAL_TOKEN`, then enter that token in the portal. Evaluation APIs reject requests without the token. Restrict access to trusted operators: runs use the project database and may call a live provider.

The run record includes fixture SHA-256 hashes, catalog fingerprint and count, selected track/model, code commit and dirty-tree state, sample, measurement boundary, timestamps, status, per-case traces, and errors. For a comparison, use runs with the same suite, track, fixture hashes and catalog fingerprint. A dirty working tree cannot be reconstructed from its commit hash alone. Imported JSON is marked unverified and is not execution evidence.

For Q&A, inspect vector/FTS hit counts and stage errors per case. The five-case quick probe on this database returned vector chunks in every case and zero FTS chunks in every case. This is a coverage diagnostic, not proof that adding FTS hits would improve relevance. The generation panel distinguishes cache hits from uncached provider calls and reports only current-run usage that the provider actually returned; cached historical usage is not current-run spend.

## What the current suites measure

| Suite         | Measurement boundary                                                                               | Interpret with care                                                                                                                                                                                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recsys`      | Production catalog loaded from Postgres, ranked in memory against 30 authored personas             | Returned-pick budget/dealbreaker checks are useful regressions. MAUT NDCG@3 and MRR reuse ranking signals to derive relevance; they measure ranker agreement, not independently judged shopper relevance. Empty results fail answerable cases; the impossible foldable case explicitly expects no result and is excluded from ranking/CSR denominators. |
| `rag`         | Retrieval plus answer generation for 20 authored answerable questions                              | Citation IDs, lexical overlap and numeric string checks are proxies. They do not establish factual entailment, fully supported answer rate, or ALCE equivalence. The 10 authored unanswerable cases are quarantined and not executed as an abstention benchmark.                                                                                        |
| `multi-turn`  | 15 authored trajectories, 37 turns, extraction/merge/ranking path with the selected provider       | Binary JGA checks only annotated slots. Retention, immediate mutation responsiveness, refine F1, and reset checks use eligible annotated turns; absent denominators are unavailable. Provider token counts require complete coverage. The schema mismatch is repaired locally; one hard-exclusion fixture still requires independent review.            |
| `load-stress` | Concurrent database retrieval of an active phone with chunks, using a deterministic query embedder | Reports actual completed attempts, successful goodput, errors, latency percentiles, and retrieval stage times. It does not measure HTTP/API capacity, generation, provider quota, or database pool saturation.                                                                                                                                          |

`all` runs recsys, rag, and multi-turn; it does not include load-stress. The historical `--suite=ablation` and `pnpm eval:stress` commands do not exist in this checkout. `pnpm eval:retrieval` is a separate older smoke-style evaluation described below.

## Dataset and current blockers

The fixtures in `fixtures/eval/` are authored development data. They have not been independently adjudicated, double-reviewed, or frozen as a held-out product-quality benchmark. The recommendation/Q&A fixture is versioned `2.1-dev`; 29 arbitrary NDCG target values and 20 citation target values were removed because they were hand-entered and unused. Its `referenceFacts` entries are largely keywords, not independently checked answer facts. A benchmark cannot be guaranteed perfect. The current preflight validates machine-checkable structure and database coverage; it cannot certify that labels, facts, prices, or source passages are true.

On 2026-10-05 the connected database had 74 active US catalog phones. Full Q&A preflight failed: `cmf-phone-1` was missing from the phone table, while `nothing-phone-2a`, `google-pixel-8a`, `oneplus-open`, and `samsung-galaxy-s24` had no chunks. Ingest verified evidence for these cases or revise the fixture with independent review, then rerun preflight. Do not silently drop missing cases or count them as successes. Quick Q&A preflight covered only its first five cases and passed; that says nothing about the remaining 15.

The `client_id` mismatch found on 2026-10-05 is repaired locally: restored original migration 0009/hash and models, atomic owner/session creation, and serialized turn persistence. Multi-turn preflight passes and real HTTP session checks run in fresh staging. The local full authored component suite currently reports 14/15; the remaining exclusion fixture needs review because the catalog cannot verify bloatware/slow-charging exclusions and the product clarifies. Full Q&A coverage still fails for the five historical fixture phones above. Deployed behavior must be reverified after publishing the repairs; local success does not update the remote site.

## Failure triage

| Preflight or run stage      | First check                                                                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fixture`                   | JSON path and case ID in the error; repair invalid shape, duplicate IDs, or turn order, and review any changed label.                              |
| `database schema`           | Compare the actual database and migration hashes with the restored models/session writer; verify `DATABASE_SCHEMA` and required owner FK.          |
| `catalog` or `corpus`       | Verify active US phones and ingested chunks for every selected Q&A phone. Missing corpus is an ingestion/fixture issue, not an answer-model score. |
| `retrieval`                 | Inspect vector, FTS, fusion and MMR stage timings plus underlying error details. A degraded vector or FTS path fails the load probe.               |
| `generation` or `provider`  | Inspect provider identity, credential/quota/timeout error, and per-case trace. Stub output never substitutes for a failed live call.               |
| `metric` or nonpassing case | Review the input, expected annotated fields, actual picks/answer, and metric denominator. Do not turn an unverified proxy into a quality claim.    |

## Release rule

For empirical verification claims, cite an exported run with exact environment, catalog and fixture hashes, provider/model, case denominator, failures, and boundary. The current synthetic cases and self-derived or lexical scores are not defensible customer-quality results. A production-readiness decision additionally needs a reviewed held-out dataset, live API tests, a controlled load sweep, fault/abuse cases, observability, deployment and incident evidence. These gates are open in the [plan](../ImplementationPlans/20.%20evaluation-validity-and-operations-repair.md).

## Hybrid retrieval — `eval:retrieval`

Script: `scripts/eval-retrieval.ts`  
Fixtures: `fixtures/eval/retrieval-fixtures.json`

Runs hybrid search (vector + FTS + RRF, etc.) for each fixture’s `phoneSlug` and `query`, and asserts on chunk count (and optional substring matches). The hybrid path **embeds the query** via Gemini, so a valid `GEMINI_API_KEY` and a **bootstrapped** database with matching chunks for the slug are required.

**Local:** `pnpm db:setup` (and real ingestion, or the CI fixture below), then `pnpm eval:retrieval`.

**CI:** The workflow job `retrieval-eval` in `.github/workflows/ci.yml` runs only when the repo defines `GEMINI_API_KEY` as a secret. It runs `db-setup`, `pnpm ci:retrieval-fixture` (minimal chunk for `apple-iphone-16-pro`), then `eval:retrieval`’s entrypoint without `.env.local`. See [ADR 0010](../adr/0010-pwa-seo-analytics-compare.md).

## Scorecard and other evals

See [ADR 0005](../adr/0005-e2e-and-evaluation.md) for the scorecard and broader evaluation posture.

## Metric provenance rule (Plan 35 WP-04)

Never write a metric you did not produce by running a command. Quote the run ID. If you could not run it, write "not measured".

- A line in `docs/**`, the README or UI copy that states a measurement (a percentage, recall, nDCG, MRR, precision, F1, accuracy, a p-latency or a millisecond figure) must carry `[run:<runId>]`. The record `eval-runs/<runId>.json` must exist and be valid. See `eval-runs/README.md`. <!-- not-a-metric -->
- A line that only looks like a metric takes a reviewer-visible `<!-- not-a-metric -->` on the same or the previous line. A document that quotes external studies, estimates or retracted figures declares `<!-- not-a-metric:file -->` in its first five lines.
- Code must not generate hits or misses from loop indices, and must not assign a numeric literal to `primaryMetricValue` outside tests and fixtures.
- `pnpm check:metrics` runs in CI on the lines a change adds. `pnpm check:metrics --all` audits every tracked file. A line that a change only moves unchanged from one place to another (for example when a document is split) is not treated as new; changing it makes it new.

## Private eval store and call budget (Plan 35 D6, D7)

Private eval data (held-out test split, labels, raw logs, corpus snapshots) does not go in this public repository, and the owner has no spare CI minutes, so it lives in a local, versioned folder:

- Set `EVAL_PRIVATE_DIR` to a folder **outside** this repo, then run `pnpm eval:store init`. It creates a local git repo with no remote; nothing is pushed.
- A dataset version is written once with a `MANIFEST.json` (file hashes, dataset hash, model IDs, prompt hashes, seed, split) and cannot be overwritten. Run configs are saved as content-addressed files under `configs/`.
- `pnpm eval:store verify` re-hashes every version; `pnpm eval:store commit "<message>"` records a snapshot in the store history. Back the folder up yourself.
- `pnpm eval:store budget` shows the LLM call budget: a nightly pool of about 5,000 judge calls a month and a one-off pool of about 20,000 calls for the WP-10 gold dataset (D6). Callers reserve calls before making them and stop at the cap; an optional daily cap supports free-tier request quotas. The free-tier quota itself is not measured yet.
- `pnpm eval:quota` measures the free-tier request limits your key pool enforces (WP-10 step 0). It sends tiny fixed prompts, so it spends real free quota: run it once yourself. It prints, per key and model, how many requests succeeded before each 429 and the quota ID, value and retry delay Google reported; with `EVAL_PRIVATE_DIR` set it saves the same to `quota/<date>.json` in the private store. `--until-daily` waits out per-minute limits to find the per-day limit (slow). Tokens per minute is not probed. Set the daily cap of the `CallBudget` pools from what it reports. For the judge providers use `--provider=nim --models=deepseek-v4.1-flash,nemotron-3-ultra` or `--provider=groq --models=<name fragment>`; these read `NVIDIA_NIM_API_KEY` and `GROQ_API_KEY`, match the fragments against the provider's model list, and also print the rate-limit headers the provider returns.
- Code: `src/services/eval/private-store/`. The store never touches a database or an LLM.

## Gold dataset v3 workflow (Plan 35 WP-10)

Run `pnpm eval:gold preflight` first: it reports (presence only, never values) whether `EVAL_PRIVATE_DIR`, both judge keys, the query set and the database are ready, and how many active chunks each queried phone has.

All steps run locally with `pnpm eval:gold` and keep private data under `$EVAL_PRIVATE_DIR/work/wp10/`. Nothing from the labels, queries or passages is written into this repository; only `eval-runs/` records (counts and metrics) are.

1. Put authored queries in `work/wp10/queries.jsonl` (schema and scrubber rules: `src/services/eval/gold/query-set.ts`). `pnpm eval:gold queries check` validates the schema, the Plan 35 composition and the leakage rule; `pnpm eval:gold leakage` runs the leakage rule alone. Extraction and recommendation queries also need a gold file next to `queries.jsonl` (`extraction-gold.jsonl`, `recommendation-gold.jsonl`, schemas in `src/services/eval/gold/task-gold.ts`); the check fails when a query has no gold or a gold line has no query. Extraction gold lists only fields the message states, and `scoreExtraction` scores those fields. Recommendation gold holds constraints only; the feasible set comes from verified catalog specs at eval time, and pairwise preferences need a human.
2. `pnpm eval:gold pool` pools candidates for each QA query and phone: vector, FTS and hybrid top 20 (add `--with-rerank` to include the LLM reranker, which spends Gemini quota), plus 5 random chunks of the same phone. It needs the eval database from `.env.local` and resumes where it stopped.
3. `pnpm eval:gold label --judge=groq` and `--judge=nim` grade the pool 0 to 3 in listwise batches through the `wp10-oneoff` call budget. A daily limit, the budget cap or repeated 429s stop the run; run the same command again to resume. `--daily-cap` and `--max-calls` limit one sitting.
4. `pnpm eval:gold review build` selects the owner's adjudication sample (decision D4: a fraction of the items; at least half drawn at random, the rest where the two judges disagree) and writes a blind local page, `review/review.html`. Grade it in a browser and download `human-grades.json`. `pnpm eval:gold review report --grades=<file>` prints the weighted kappa on the random part (accept at 0.6 or higher), per-judge kappa, position bias and length bias; add `--record` to write the run record. The sheet does not have to wait for both judges: `review build --any-judge --size=300` draws the random part from every passage one judge has graded and the disagreement part from the passages both have graded, and `review report` picks up the grades that arrive later. A smaller `--size` than the D4 share gives a wider interval on the kappa. `review second` and `review report-second` do the same for a second human on a subset, giving the human-human ceiling.
5. `pnpm eval:gold build --version=3.0.0` checks the query set again and writes the immutable dataset version `gold-v3` (queries, pool, qrels with the source of each grade) into the store.

The judges are Groq `openai/gpt-oss-120b` and NVIDIA `nvidia/nemotron-3-ultra-550b-a55b`, a different family from the Gemini generator. Their pacing is set under the limits measured with `pnpm eval:quota`. None of this has labeled real data yet, so no label quality figure exists.

## Nuggets and pairwise preferences (Plan 35 WP-10, WP-13)

- `pnpm eval:gold nuggets --judge=nim|groq` drafts the facts each answerable `dev` question's answer should contain,
  from passages labelled 2 or higher, into `work/wp10/nuggets.jsonl`. It resumes where it stopped.
  `pnpm eval:answers nuggets --name=<label> --judge=...` then reports how many of those facts the answers state.
  The facts are model drafts that no person has checked.
- `pnpm eval:recommender prefs build --name=<label>` writes `work/wp13/<label>/preferences.html`: pairs of phones that
  meet a persona's constraints. Choose in the page, download the file, then
  `pnpm eval:recommender prefs report --name=<label> --answers=<file>` says how often the ranker agrees.

## Publishing the benchmark (Plan 35 WP-42)

`pnpm eval:gold publish --version=<built version>` writes "RECSY-PhoneQA v1" to `$EVAL_PRIVATE_DIR/publish/`: the authored `dev` questions, their graded labels, and for each passage a source link with an excerpt of at most 40 words (`--excerpt-words`). Reddit passages carry the link only. The `test` split, questions from user logs and passages without a known source are left out, and the command stops if a test question has leaked into the repository. It needs the eval database for the source links. Nothing is copied into this repository: read the output, choose a licence, then publish it. Nuggets are not part of v1.

## Retrieval harness v3 (Plan 35 WP-11)

`pnpm eval:retrieval:v3` scores the real retrievers against the graded qrels of the private dataset `gold-v3` (built by `pnpm eval:gold build`). It needs the eval database from `.env.local` and writes per-unit scores to `$EVAL_PRIVATE_DIR/work/wp11/runs/`. A unit is one (query, phone) pair.

- `pnpm eval:retrieval:v3 run --name=baseline` runs `vector`, `fts`, `hybrid` (production defaults, rerank off) and `hybrid-no-diversity` (MMR lambda 1) on the dev split. Add `--systems=...,hybrid-rerank` to include the LLM reranker (it spends Gemini quota and is not cached). The test split needs `--final`, so it is not used for tuning by accident.
- Metrics: Recall@5/8/20 (relevant means grade 2 or 3), nDCG@5/8 (gain 2^grade - 1), MRR, `judged@8` (the share of the top 8 that has a label; low means the system returns passages the pool never covered, so its scores are a lower bound), the share of searches that returned anything, and each system's unique relevant finds. Chunks with no label count as not relevant. Intervals are seeded bootstrap intervals over units. <!-- not-a-metric -->
- Query embeddings are cached in the private store by model, task type and text hash, so a rerun does not call the embedding API.
- `pnpm eval:retrieval:v3 compare --base=baseline --head=<run>` is the local regression gate: a paired bootstrap of head minus base, and exit code 1 when the whole 95% interval is below zero. Run it before merging a change to retrieval, chat or fixtures. Per decision D7 there is no CI job and no deploy key; the gate runs on the owner's machine. <!-- not-a-metric -->
- `--record` writes a public run record in `eval-runs/` (aggregates only). A run with failed searches is refused unless `--allow-errors` is given, so failures cannot pass as low scores. Re-ingest changes chunk IDs, so labels are keyed by `sourceId:contentHash` and survive it; chunks whose text changed lose their labels and show up in `judged@8`.

## Answer-quality harness (Plan 35 WP-12, deterministic part)

`pnpm eval:answers` runs the production streaming entry point (`runPhoneQnaStream`, the one `/api/ask` uses) on the single-phone QA queries of the gold set, with the chat cache off, and scores the text the user was shown (the streamed deltas), not the post-processed final text. It needs the eval database and a Gemini key from `.env.local`.

- `pnpm eval:answers generate --name=<label>` stores each answer and its retrieved passages in `$EVAL_PRIVATE_DIR/work/wp12/<label>/answers.jsonl` (private: it holds answer text). It paces Gemini calls with `--rpm` (default 4, under the measured limit of 5 per minute per model), resumes where it stopped, retries answers that errored and stops after 5 errors in a row. The test split needs `--final`.
- `pnpm eval:answers report --name=<label> [--record]` is offline and free. It reports abstention precision and recall and the false-abstain rate (answerable and unanswerable questions only), how many adversarial questions were declined, answers with a phantom citation tag, answers whose numbers are missing from their passages, citation coverage, how often the shown text differs from the final text, and time to first token. Proportions have Wilson intervals. <!-- not-a-metric -->
- "Declined" means the system abstained or the answer has no citation tag at all. The system prompt requires a tag on every substantive claim, so this is a proxy; a judge pass will replace it.
- `pnpm eval:answers judge --name=<label> --judge=groq|nim` sends each answer to a judge from a different family than the Gemini generator, one call per answer, through the `nightly` call budget. For every sentence the judge says whether it states a checkable claim, how well the passages it cites support it and how well any retrieved passage supports it. Results are cached by answer text and prompt hash and resume after a stop. `report` then adds, per judge, the unsupported-sentence rate, citation precision (of the claims that cite something, the share fully supported) and citation recall (of all claims, the share fully supported by their citations), with intervals that resample whole answers. With both judges it also reports their agreement. <!-- not-a-metric -->
- A judge's numbers are untrusted until it agrees with you. `pnpm eval:answers validate build --name=<label>` writes a blind page of about 100 cited sentences; grade how well the cited passages support each (0, 1 or 2), save the downloaded JSON as `support-grades.json` in the run folder and run `validate report`. A judge below weighted kappa 0.6 is not trusted, and `report --record` leaves its numbers out of the run record.
- The buffered path (`runPhoneQna`) and the streaming path (`runPhoneQnaStream`) differ. The buffered path removes the citation tags that the lexical entailment gate rejects; the streaming path has already shown the text, so it keeps them and only counts the claims. `src/services/chat/answer-parity.test.ts` pins this. The harness scores the streaming path, so it is the stricter view; `eval-quality.ts`, the Simulation Studio Q&A runner and the MCP server still call the buffered path and look better than what a streaming user sees. The entailment gate itself is a word-overlap heuristic, not a trained entailment model, which is one reason a judge is needed.
- Not measured: nugget recall and numeric accuracy against catalog specs (they need the nuggets and the unit normalization of Plan 35 WP-23).

## Recommender evaluation (Plan 35 WP-13)

`pnpm eval:recommender extract generate --name=<label>` runs the production `extractUserRequirements` over the extraction queries of the gold set (`queries.jsonl` and `extraction-gold.jsonl` from `pnpm eval:gold`). Multi-turn edits replay their earlier turns first and carry the previous state forward, as a session does. It paces Gemini (`--rpm`, default 4), resumes, retries errored cases and stops after 5 errors in a row. The test split needs `--final`.

`pnpm eval:recommender extract report --name=<label> [--record]` is offline. It reports, with Wilson intervals, the accuracy of each slot the gold states (budget, aspects as the top-N set, liked and disliked brands, foldable, weight, must-have terms, whether a clarifying question was right) and the share of messages with every slot right, split into single-turn and multi-turn edits. These are exact-match accuracies per slot, not token-level F1. <!-- not-a-metric -->

`pnpm eval:recommender rank --name=<label> [--record]` runs the production ranker on the constraints of each persona in `recommendation-gold.jsonl`, with no LLM call, so it costs no quota and isolates ranking from extraction. It needs `DATABASE_URL`. The ranker is called as production calls it: no relaxation, equal aspect weights, no query embedding. A separate verifier (`ranker-eval.ts`) checks each pick against the same catalog specs and reports, with Wilson intervals: personas whose picks break a requested constraint, personas with a pick whose constraint the spec cannot confirm, personas with a feasible phone that got no picks, personas the gold marks infeasible that still got picks, and personas where phones were left out only because a requested feature is unknown in their spec (Plan 35 N-13). Coverage is the number of distinct phones picked out of the catalog. <!-- not-a-metric -->

The verifier reads the same catalog as the ranker, so it guards the filter path and the handling of missing data. It is not independent proof that the catalog specs are right, and it does not measure whether the order of the picks suits the persona. Feasibility ignores 5G and eSIM, which the ranker infers from brand, year and chipset.

Not built yet: the blinded pairwise preference comparison (that needs rater time), and a nugget-level check of the answers.

## Run records

Harnesses write the public summary with `writeRunRecord` (`src/services/eval/run-record.ts`): counts, metric values with a confidence interval (or an explicit `ci95: null` when not computed), hashes, model IDs and call counts. The schema has no free-text fields, so query and answer text cannot reach `eval-runs/`; raw outputs go to the private store. A run record is never overwritten.

## Scorecard validity (Plan 35 WP-14)

The aspect scorecard (seven 1-10 scores per phone) has never been checked for noise or against measurable quantities. `pnpm eval:scorecard` measures that before anyone changes it. It needs `DATABASE_URL`; `repeat` also needs a Gemini key.

1. `pnpm eval:scorecard sample --name=<label>` picks 20 active phones with all seven aspects, spread over four price segments (under 300, 300-600, 600-1000 and 1000 plus USD), with a seed. It stores their catalog anchors (battery capacity, peak brightness, wired charging power).
2. `pnpm eval:scorecard repeat --name=<label> --runs=3` reruns the production scorecard agent with `force` and snapshots the rows after each run (20 x 7 x 3 = 420 extraction calls at the measured 5 per minute per model, so plan for it). It overwrites the stored scores of those 20 phones with the last run, as a normal refresh does. For a second model, set another `LLM_CHAT_MODEL` and run `repeat --label-prefix=b`.
3. `pnpm eval:scorecard report --name=<label> [--compare=b] [--record]` is offline. It prints the test-retest SD per aspect, the share of same-segment phone pairs whose order flips between runs, Spearman agreement with the anchors, confidence calibration (does higher stated confidence go with less movement across runs), inter-model Spearman and the decision. <!-- not-a-metric -->

Decision rule (from the plan): more than 20% within-segment flips, or Spearman below 0.5 against an objective anchor, starts WP-25 (pairwise Bradley-Terry scorecard). Anchors come from catalog specs, so a pass means the score moves with a measurable quantity, not that it matches battery life in use. Not measured yet: the numbers above have not been produced in any session; no figure is claimed. <!-- not-a-metric -->

## Multi-turn simulator (Plan 35 WP-15)

`pnpm eval:simulator generate --name=<label>` plays a user simulator against the production requirement extractor and ranker, one dialogue per recommendation persona of the gold set. Each persona becomes a card (budget, up to two priorities, hard features, platform) with a seeded reveal schedule: turn 1 states the budget and the first priority, later turns add two new facts at a time, and about half of the dialogues end with a budget change that tests whether the system follows an edit. The simulator never sees the catalog or a target phone. It runs on Groq by default (`--simulator=nim` also works), a different model family from the Gemini system under test, through the `nightly` call budget; extraction is paced at 4 per minute (`--rpm`). The run resumes and stops after 5 errors in a row. The test split needs `--final`.

Leakage control (after Zhu et al., arXiv 2403.16416): every simulated message goes through a classifier. A dialogue that names a catalog phone, a brand outside its card, a spec with a unit (mAh, MP, Hz, GB, W, nits), a chipset, or a price that is not on the card is discarded and counted. A fact said before its turn is reported as an early reveal and kept. The classifier is rule-based with a name list from the catalog, so a paraphrased spec can slip through; dialogues are stored in the private store for a manual spot check.

`pnpm eval:simulator report --name=<label> [--record]` is offline. It reports slot capture (said now, held now), slot retention (said earlier, still held), whether a budget change was followed at once, the share of dialogues that reached a pick satisfying every final constraint and the median turns to it, with Wilson intervals, and the discard rate. Slot matching uses the same terms as the extraction eval, so a differently worded must-have counts as a miss. These are simulator results, not user results. Not measured yet: no dialogue has been generated in any session. <!-- not-a-metric -->

## Full-text search rewrite (Plan 35 WP-21)

Full-text search used `websearch_to_tsquery` over the whole question, which ANDs every word, so one word the chunk lacks gives zero hits. `RETRIEVAL_FTS_REWRITE=true` makes `FtsSearch` try a salient-term OR query first (`src/services/retrieval/fts-query.ts`): 2 to 6 terms, question words, stop words and the phone's own brand and model tokens removed, spec-like tokens (`5000mah`, `ip68`, `120hz`) first and prefix-matched, domain synonyms as a second group ranked at 0.3 of the main group, ranked with `ts_rank_cd` plus the weighted source title. If it finds nothing or fails, the legacy AND query and the trigram fallback run as before. The flag is off by default: under the plan's acceptance rule it is turned on only after `pnpm eval:retrieval:v3 run` with the flag off and on, then `compare`, shows FTS hit rate, FTS-only recall and fused nDCG improving with an interval that excludes zero. Not measured yet. <!-- not-a-metric -->

## Fusion tuning and calibrated abstention (Plan 35 WP-22)

`pnpm eval:tuning collect --name=<label>` runs the real vector search (with embeddings), FTS search and hybrid retriever once for each labelled query and phone of `gold-v3` and stores the candidate lists and the retrieval signals in `$EVAL_PRIVATE_DIR/work/wp22/<label>/`. Everything after that is offline and costs no quota. Use `--split=test --final` for the one test collection; `--fts-rewrite` collects with the WP-21 query.

- **Fusion grid.** `pnpm eval:tuning grid --name=<label>` replays weighted RRF (k 20, 40, 60, 100; vector weight 0.5 to 0.9, FTS weight the complement) and MMR lambda (0.4, 0.6, 0.8, 1) over the stored lists with the production functions, scores nDCG@8 per query, and recommends the best cell only if the paired-bootstrap interval of its gain over the current defaults is entirely above zero. Otherwise the defaults stay. It also prints recall and nDCG for final K of 5, 6, 8, 10 and 12, so the owner can weigh evidence size against prompt tokens; K is never changed automatically. `confirm --name=<dev> --test-name=<test> --final` scores the dev winner once on the test collection. <!-- not-a-metric -->
- **Abstention.** `pnpm eval:tuning abstain fit --name=<label> --target=0.05` fits a logistic model for "the retrieved evidence can answer this" over the max vector similarity, the margin between the best and third-best vector similarity, the best FTS rank, whether FTS found anything and the number of chunks. The threshold is chosen on out-of-fold predictions so that at most the target share (default 5%, the owner's choice) of answerable queries is turned away, and the old rule (similarity below 0.72 and no FTS hit) is evaluated on the same rows for comparison. `--write-model` writes the coefficients to `src/services/chat/abstention-model.json` with a run record ID; the gate in `crag-gate.ts` uses the file only when it has a run ID and its features match the code, otherwise the old rule stays. `abstain evaluate ... --final` checks the model once on the test collection. <!-- not-a-metric -->
- Queries without a phone are not collected. Not measured yet: no tuning or fit has been run in any session, so no parameter or threshold is claimed. <!-- not-a-metric -->

## Answer consistency check, support check and unverified marker (Plan 35 WP-23)

The check that used to be called the "NLI gate" (`src/services/chat/nli-gate.ts`) was never natural-language inference. It is now `consistency-check.ts`: for each cited sentence it compares numbers and units with the cited chunk (`numeric-quantities.ts`) and measures word overlap with it. Result fields keep their old names (`entailmentScore`, `unsupportedClaimCount`) because they are stored in `chat_queries`; read them as consistency scores.

- **Streaming behaviour (option b).** The streaming path has already shown the text, so it no longer only counts a rejected claim: the `final` result and the NDJSON `done` event carry `unverifiedSentences` (citation tags removed), and the answer page underlines each such sentence and adds "couldn't verify this against the cited source". The buffered path still strips the rejected citation tag.
- **Support check (off by default).** `ANSWER_SUPPORT_CHECK=true` adds one structured call per answer to `LLM_FAST_MODEL` (`src/services/chat/support-check.ts`): each cited sentence and its cited chunks go in one prompt, and the reply is `supported`, `not_supported` or `contradicted` per sentence. Sentences that are not `supported` join the marker list. It fails open: an error, timeout or malformed reply adds no marker. Its accuracy is not assumed; turn it on only after `pnpm eval:answers validate` shows the judge and the support check agree with the owner's grades. Not measured yet. <!-- not-a-metric -->
- **Offline callers.** `runPhoneQnaCollected` drains the streaming pipeline and returns what the user sees. `rag-runner`, `scripts/eval-quality.ts` and the MCP server now use it, so their scores no longer look better than the streaming page. The simulation runner and `pnpm eval:answers generate` already used the streaming path.
- **Marker rate.** `pnpm eval:answers report` prints "unverified marker": the share of answered (not declined) questions with at least one marked sentence, with a Wilson interval, over records that carry the field. A high rate with the support check off means the word-overlap heuristic is noisy, not that the answers are bad. Not measured yet. <!-- not-a-metric -->

## LLM reranker decision (Plan 35 WP-24)

`RETRIEVAL_LLM_RERANK` (Gemini picks the final chunks from the top of the MMR list) has never been measured. The retrieval harness already had a `hybrid-rerank` system; it now times every search, paces the rerank at `--rerank-rpm` (default 4, under the free limit of 5 per minute per model), takes each rerank call from the `nightly` call budget (`--pool`), and counts how often the rerank was applied rather than silently falling back to the MMR order.

1. `pnpm eval:retrieval:v3 run --name=rr-dev --systems=hybrid,hybrid-rerank` (dev split; about one chat call per labelled query and phone, so check `remaining` in the ledger first).
2. `pnpm eval:retrieval:v3 rerank-decision --name=rr-dev` applies the plan's rule: keep the reranker only if recall@8 and nDCG@8 both improve with a paired 95% bootstrap interval above zero, the added p95 latency is within `--max-added-p95-ms` (default 1500, the author's choice, not a measurement) and the rerank was applied on at least 90% of searches. It prints KEEP or DELETE with the reasons and exits 1 on DELETE. <!-- not-a-metric -->
3. Confirm once on the test split (`--split=test --final`) before acting. On DELETE, remove `src/services/retrieval/llm-rerank.ts` and the `rerank: 'llm'` branch in `retriever.ts`; on KEEP, set `RETRIEVAL_LLM_RERANK=true` in the deployment. Latency in the run is measured against the local database and the free Gemini key, so the owner decides whether production latency (WP-31) is acceptable. Not measured yet. <!-- not-a-metric -->

## Scorer fingerprint (Plan 35 WP-25, always-on part)

Scorecard scores are skipped as "unchanged" when the fingerprint of the phone's active chunks matches the last successful run. The fingerprint now also covers what produced the score: the model (`LLM_CHAT_MODEL`) and a hash of the extraction prompt (`scorecardPromptHash`, which renders the real message builder on a fixed fixture, so any edit to the system prompt or the message layout changes it with nothing to remember to bump). Changing either re-scores the phones on the next scorecard run. `aspects` and `scorecard_runs` store `scorer_model` and `prompt_hash` (migration 0023; older rows have NULL, meaning unknown, and are re-scored once because their stored fingerprint no longer matches). After deploying, expect one full re-score of the catalog at the free-tier pace.

The pairwise Bradley-Terry scorecard is not built. The plan starts it only if `pnpm eval:scorecard report` shows more than 20% same-segment flips or an anchor Spearman below 0.5, and that report has not been run, so there is nothing to justify the extra code and the 20,000-call design yet. When it triggers: both orders, about 6 neighbours per phone inside an aspect and price segment, strengths with standard errors replacing the self-reported confidence. <!-- not-a-metric -->

## Hard constraints: unknown is not absent (Plan 35 WP-26)

The ranker used to treat a spec that says nothing as a failure: a phone with no recorded headphone jack, weight or refresh rate was dropped from a must-have search, so the catalog's gaps removed phones that might fit. Now:

- **Tri-state features.** `featureStatus` (`hard-features.ts`) returns `yes`, `no` or `unknown` for NFC, wireless charging, headphone jack, microSD, 5G, water resistance, eSIM, telephoto, high refresh rate and compact size. Only `no` excludes. A must-have that is `unknown` keeps the phone, ranks it below phones that are confirmed (it earns half the must-have credit), and the card shows "Couldn't confirm: wireless charging". A recorded weight over the limit or a screen outside the range still excludes; a missing one keeps the phone and is listed as unconfirmed.
- **Typed deal-breakers.** "no headphone jack" excludes a phone confirmed to lack one, a bare "wireless charging" excludes a phone confirmed to have it, and a phone whose spec is silent stays in with "Couldn't rule out: ...". Platform and unrecognized deal-breakers (for example "curved screen") still use the substring check on the phone's text, and that check is the only one that can be wrong in either direction.
- **GSMArena extraction.** `gsmarena-parse.ts` reads battery, charging, display, NFC, jack, card slot, IP rating, weight and dimensions from the `[data-spec]` rows by fixed rules; the model fills the rest and may no longer write 0 for a wattage the page does not state (the old prompt told it to). The row keys are from GSMArena's markup as the author knows it and are tested on fixtures, so check them on a live page.
- **Exchange rates.** `loadExchangeRates` reads the `exchange_rates` table (rows younger than a week) over the static table, and `pnpm catalog:rates` refreshes it from open.er-api.com; schedule it daily (WP-35).
- **Coverage.** `pnpm catalog:coverage` prints, per feature, how many active phones say yes, say no or say nothing.
- **Before and after.** Run `pnpm eval:recommender rank` on the master from before this change and on this one, same dataset: the wrongly excluded count (phones dropped only because a requested feature is unknown) is the measure; it should fall, and the constraint-violation count among picks must not rise. Not measured yet. <!-- not-a-metric -->
- **Not done.** Extending the matrix with further features (update years, IP level, charging-wattage thresholds, weight, stylus, satellite messaging, regional 5G bands) is left until real requests exist: the only queries available are the authored seeds, which were written from the current matrix and cannot say what users ask for. Collect them with the WP-16 feedback flywheel first.

## Source conflicts, sponsorship, injection and dates (Plan 35 WP-27)

What changed and what it does not do:

- **Spec conflicts.** `src/services/retrieval/source-conflicts.ts` finds numeric claims in chunk text (battery, charging watts, refresh rate, screen size, weight, RAM, peak brightness) that differ from the phone's catalog spec by more than a per-kind tolerance. It skips comparisons, other variants and refresh rates below the catalog maximum. The catalog can be wrong, so a flag marks a chunk for review. Its false-positive rate is not measured.
- **Quarantine.** A chunk with `metadata.quarantined = true` is excluded from vector and full-text retrieval, unless a reviewer sets `metadata.quarantineCleared = true`. No migration: retrieval already reads `chunks.metadata`.
- **Sponsorship.** Ingest now flags sources that disclose a paid placement (`metadata.sponsored`) or use affiliate links (`metadata.affiliate`). A sponsored citation shows a "Sponsored" label in the popover, and one phone's scorecard evidence takes at most one sponsored chunk and about 40% of its passages from one creator or site (`src/services/scorecard/evidence-caps.ts`). Detection is by disclosure phrases, so an undisclosed paid review is not caught. Its miss rate is not measured. <!-- not-a-metric -->
- **Prompt injection.** Chunks that address an AI model are quarantined at ingest (`quarantineReason = addresses_model`). The patterns are narrow on purpose; a new phrasing will pass.
- **Dates.** Article ingest reads the page's own publication date (JSON-LD, meta tags, `<time>`) and rejects future, pre-2005 or unparseable values. Reddit and YouTube already store theirs.

Run against the stored corpus (needs `DATABASE_URL`, no LLM). Each is a dry run until `--apply`; read the dry run first:

```
pnpm sources:audit conflicts
pnpm sources:audit sponsorship
pnpm sources:audit injection
pnpm sources:audit dates [--fetch] [--limit=200]
```

Add `--apply` to write the flags. `--fetch` re-reads undated articles through the polite HTTP layer (robots.txt and per-host rate limits). To undo one flag by hand set `metadata.quarantineCleared` on the chunk. WP-35 schedules the dry runs nightly.

## One gateway, declared tasks, pinned models (Plan 35 WP-30)

- **One routing layer.** The unused `ModelGateway` (`llm/model-gateway.ts`) is deleted. `ModelGatewayProvider` in `src/services/llm/gateway/` is the only router.
- **Tasks are declared.** A chat or structured call that carries a `usageContext` must set `taskClass` in it (`ChatUsageContext`, enforced by the type checker). The router no longer infers the class from words in `area`, `feature` or `source`, so renaming a usage label cannot change which model answers. The one call that had no class (`session-title-llm`) now declares `GROUNDED_SYNTHESIS`, the route it already took.
- **Models come from configuration.** `LLM_BALANCED_MODEL` and `LLM_REASONING_MODEL` set the Gemini ids in the routing pools. `LLM_ALLOW_PREVIEW_MODELS=false` removes every preview or experimental id from the pools.
- **Route changes are visible.** `src/services/llm/gateway/route-table.test.ts` snapshots the pools and the task-to-tier map in `fixtures/llm/route-table.snap.json`. It detects a change; it does not measure quality. Before updating the snapshot, rerun the answer eval for the changed route and cite the run.

Not done here, because it needs your key and your quota:

1. The default Gemini id is still `gemini-3-flash-preview`, because that is the model whose free-tier limit you measured. Google's model list now shows stable Flash ids (for example `gemini-3.6-flash`, `gemini-3.8-flash`). Probe one with `pnpm eval:quota --provider=gemini --models=<id>`; if the free tier serves it at a usable rate, set `LLM_BALANCED_MODEL=<id>` and `LLM_ALLOW_PREVIEW_MODELS=false`, then run `pnpm eval:answers generate` and `judge` and compare with the preview run.
2. `LLM_REASONING_MODEL` defaults to `gemini-2.5-pro`, which Google lists as deprecated and routes to a replacement. Pin the replacement id the same way.
3. The `fast` pool starts with `llama-3.1-8b-instant`, so requirement extraction (`EXTRACTION`) runs on it first. No run compares that with Gemini on this task. Compare with `pnpm eval:recommender extract generate` and `report`, once with the Groq model first and once with a Gemini id in `LLM_BALANCED_MODEL` and the `EXTRACTION` class moved to the balanced tier.

## Model call spans, first-token time and cost per call (Plan 35 WP-31)

- **Spans.** Each gateway chat, stream and structured call opens an OpenTelemetry client span (`src/services/llm/genai-telemetry.ts`) with the GenAI convention keys (`gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`) plus `recsy.llm.task_class`, `recsy.llm.tier`, `recsy.llm.ttft_ms` and `recsy.llm.cost_micros`. Prompts and answers are never attached. With no OpenTelemetry SDK registered the spans do nothing, so they cost nothing locally and in tests.
- **Recorded rows.** The same fields go into `llm_usage_events.metadata` (`ttftMs` for streams, `costMicros`, `priceVersion`). The price table is versioned (`PRICE_TABLE_VERSION` in `src/services/metering/pricing.ts`); its prices come from Plan 25 and were not re-checked here. A model missing from the table gets `costMicros: null`, never a guessed price.
- **Command center.** `/internal/command-center` shows latency p50 and p95, first-token p50 and p95, mean tokens and mean list-price cost per feature, from the last 7 days of recorded calls (`src/services/internal/llm-performance.ts`). Calls without a recorded value show "not recorded" or "not priced". Cache hits are left out. Cost is a list-price equivalent: on the free tier the real bill is zero. The numbers exist only after real traffic or an eval run has written events; nothing from this environment is a result. <!-- not-a-metric -->

To see the spans in a trace backend (needs a deploy and an account, so it is yours to do): add `@vercel/otel`, create `src/instrumentation.ts` that calls `registerOTel({ serviceName: 'recsy' })`, and read the traces in Vercel's observability view or point an OTLP exporter at your backend. Sampling and retention are set there.

## HTTP load test with SLOs (Plan 35 WP-32)

`pnpm load:ask --base-url=https://<preview>.vercel.app --phones=google-pixel-9,oneplus-13 [--requests=40] [--rpm=6] [--concurrency=2] [--record]` sends real `POST /api/ask` requests to a deployed preview that uses the real model provider. It reads the NDJSON stream as the browser does and reports first-token time and total time (p50 and p95), the error rate, the number of rate-limited (429) requests and the slowest `Server-Timing` stages, then a verdict against `fixtures/load/slo.json`. <!-- not-a-metric -->

- **Targets are yours to set.** `fixtures/load/slo.json` starts at first-token p95 of 2,500 ms and an error rate below 1%, the plan's starting values. A run needs at least 30 successful requests and at most 10% rate-limited ones; otherwise the verdict is "unmeasurable", never a pass. <!-- not-a-metric -->
- **Safe by default.** Only `localhost`, `127.0.0.1` and `*.vercel.app` hosts are accepted (`--allow-host=<host>` for another). The default pace is 6 requests a minute, which fits a free-tier Gemini key (about 5 a minute per model); raise `--rpm` only with the key pool.
- **Stage timings** need `LOAD_OPERATOR_TOKEN` set to the operator token, because the server hides `Server-Timing` from the public. Move rate limiting to Redis only if its stage ranks in the top three of the printed list.
- **Record a run** with `--record`: it writes `eval-runs/<runId>.json` (first-token and total times, error rate with a Wilson interval) so a result can be cited as `[run:<runId>]`.
- **What the tests cover.** The stream reader, the percentile and 429 handling and the verdict logic are unit-tested (`src/services/eval/load/ask-load.test.ts`), and the script ran against a local fake server to check the mechanics. That says nothing about the service: no latency or error rate has been measured. Run it from your machine against a preview.

## pgvector filtered search and database size (Plan 35 WP-33)

Vector search is filtered to one phone (`WHERE c.phone_id = ...`). With an HNSW index that filter is applied after the index returns its nearest candidates (`hnsw.ef_search`, 40 by default), so a phone with few chunks can get fewer rows than asked for. pgvector 0.8.0 added `hnsw.iterative_scan`, which keeps scanning until the limit is met.

- **Check your database:** `pnpm vector:plan-check [--k=30] [--phones=40]` (read-only, needs `DATABASE_URL`, no LLM). It prints the pgvector version, `hnsw.ef_search`, how many probed phones got fewer rows than `min(k, chunks)` from the production query and from the same query with iterative scan on, each one's recall against an exact search, whether the plan used the HNSW index, the database size and the biggest tables. The probe uses a chunk of a different phone as the query vector, which is the case where the filter removes most candidates. It is a count on your database, not a quality metric.
- **The setting:** `PGVECTOR_ITERATIVE_SCAN=strict_order` makes the retriever set `hnsw.iterative_scan` for the length of each vector query's transaction. It is off by default because it needs pgvector 0.8.0 or later and a check first. Only `strict_order` is offered: `relaxed_order` can return rows out of order, which would break the ordered LIMIT.
- **Tier decision:** compare the printed database size with your Supabase plan's limit and the usage page's egress. Nothing here picks a tier.

## Online eval loop (Plan 35 WP-16)

Live traffic feeds a human review queue. No step calls a model.

- **Sample.** Schedule the `recsy-eval-sample` job in `drizzle/scheduler.sql`, or run `pnpm eval:online sample [days]`. It queues a few cases per stratum: wrong-spec reports, thumbs down, abstentions despite similar evidence, unsupported claims, dismissed picks, and random answered, abstained and recommended cases.
- **Review.** Open `/internal/eval/review`, enter the eval access token, and mark each case good, bad or skip with an optional failure tag.
- **Promote.** `pnpm eval:online export` writes reviewed questions, scrubbed of emails, links, handles and numbers, to `$EVAL_PRIVATE_DIR/work/wp16/`. Read them before using them, add the keepers to the `dev` split, and never to `test`. They come from real users, so decide before sending them to a free model tier that trains on inputs.
- **Deletion.** The queue stores references only, so clearing history or deleting an account removes the queued cases. Files already exported are anonymized copies and are not removed.
- **Drift.** The `eval_drift` alert compares the last week's abstention, unsupported-claim, thumbs-down and non-Latin question rates with the four weeks before. The limits in `drift.ts` are starting choices. Query category mix and judge scores are not tracked, because no category or online judge exists.
- **Changes.** `eval-triggers.json` records hashes of prompts, ranking constants, judges and default models. When one changes, `pnpm test` fails until you run the matching evals and then `pnpm eval:triggers --write`.
