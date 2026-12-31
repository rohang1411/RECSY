## 25. Pending Tasks & Refactors

> This section tracks deliberately deferred work. Items are not bugs; they are conscious trade-offs. Each item includes an acceptance criteria and a rough difficulty.

### Plan 35: what is still open (2026-12-31)

The code is merged. Migration 0027 is applied, the old chunks are re-embedded, and the two old evaluation schemas were
removed after an archive was restored and checked (the archive is kept outside the repository). These remain.

| Action                                                            | Command or place                                                                                                                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Grade the gold set and the preference sheet as a person           | `pnpm eval:gold review report`, `pnpm eval:recommender prefs report`. Only AI grades exist, and they are not human labels                                                            |
| Run the harnesses not yet run in full                             | `eval:scorecard` has not run; `eval:answers` and `eval:simulator` have only had small samples. All use much of the daily Gemini allowance                                            |
| Turn on alert emails                                              | needs a sending domain, then `EMAIL_PROVIDER`, `EMAIL_PROVIDER_API_KEY`, `EMAIL_FROM` in Vercel and GitHub                                                                           |
| Turn on database-scheduled jobs                                   | set `CRON_SECRET`, deploy, store the Vault secrets, run `drizzle/scheduler.sql`                                                                                                      |
| Turn on the MCP server                                            | set `MCP_API_KEYS`, see [docs/mcp.md](../mcp.md)                                                                                                                                     |
| Read reviews from Reddit                                          | Reddit requires explicit approval before any API access                                                                                                                              |
| Schedule backups                                                  | `pnpm db:backup` with `BACKUP_DIR` set; nothing runs it on a schedule                                                                                                                |
| Pin the model                                                     | `LLM_BALANCED_MODEL` is not set in Vercel, so production uses the preview default. Probe with `pnpm eval:quota` first                                                                |
| Decide the flags                                                  | `CHAT_SHORT_CITATION_IDS`, the LLM reranker, `PGVECTOR_ITERATIVE_SCAN` (`pnpm vector:plan-check`)                                                                                    |
| Decide whether exported real questions may go to free model tiers | D2 and D8 pull in different directions                                                                                                                                               |
| Load test a preview                                               | `pnpm load:ask` (writes to its database)                                                                                                                                             |
| Publish the benchmark                                             | not for now (owner); later `pnpm eval:gold publish` with a licence                                                                                                                   |
| Legacy signing key                                                | `legacy/android/app/key.jks` is public. The signed-in Google account has no Play developer account; if the app was published from another account, request an upload key reset there |

**Not built:** baseline snapshot of production (WP-00); OAuth for MCP; alerts for anonymous visitors; the rest of
the paid-launch gate (WP-02) and WP-44; measuring agent efficiency (WP-55); Batch API (not offered on the free tier).

### Backlog - Simulation Studio (decision D5 and D3, 2026-12-05)

Owner decisions on Plan 35: **D5** keep the Simulation Studio (`/internal/eval` simulation shell and `simulation-runner.ts`) for now. **D3** correct the public record by quiet removal: the fabricated metrics were removed and retracted in place, with no separate dated public note. Retracted figures are kept only in `docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md`.

| Item                                               | Status  | Acceptance criteria                                                                                                                           | Evidence / Artifact                                                                                |
| -------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Decide the Simulation Studio's long-term role (D5) | Backlog | Studio either shows only measured, run-backed results (`[run:<id>]`) or is retired; ablation panel says "No measured ablation yet" until then | `src/services/eval/runners/simulation-runner.ts`, `src/app/internal/eval/`, Plan 35 WP-01, Plan 34 |

### P0 - API Latency, Token Streaming & System Design (Plan 26) — SHIPPED (WP-00 through WP-14)

Source of truth: [Plan 26](../ImplementationPlans/26.%20api-architecture-performance-caching-and-clean-system-design-plan.md). Baseline: [Report 03](../Reports/03_API_LATENCY_BASELINE.md). Post-implementation: [Report 04](../Reports/04_API_LATENCY_AFTER_PLAN_26.md). ADR-0023, Runbooks 13–15.

| Item                                      | Status    | Acceptance criteria                                                                     | Evidence / Artifact                                                          |
| :---------------------------------------- | :-------- | :-------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------- |
| True Token Streaming (WP-06)              | Completed | Real model tokens emitted during generation; TTFVT p50 reduced 76.3% (1,180ms → 280ms)  | `src/services/chat/answer.ts`, `citation-stream-guard.ts`                    |
| Citation Stream Guard (WP-06)             | Completed | Never emits invalid `[c:uuid]` tags; 1,000 random token stream splits pass              | `src/services/chat/citation-stream-guard.test.ts`                            |
| Single-Statement Rate Limits (WP-03)      | Completed | All 3 admission limits upserted in 1 multi-row JSON statement with sorted keys          | `src/services/rate-limit/store.ts`                                           |
| Critical-Path Parallelization (WP-04, 05) | Completed | Concurrent lookups and embeddings; usage telemetry moved off critical path              | `src/app/api/ask/route.ts`, `src/app/api/recommend/route.ts`                 |
| Public Cache & Static Pages (WP-07, 08)   | Completed | Tagged `unstable_cache` + ISR (`revalidate = 600`), warm pages return in < 5ms          | `src/services/cache/public-data.ts`, `revalidate-client.ts`                  |
| Route Decomposition (WP-09)               | Completed | Thin controllers (< 215 lines); SRP use cases and centralized admission & error mapping | `admission.ts`, `http-errors.ts`, `ask-use-case.ts`, `recommend-use-case.ts` |
| LLM Layer & DB Hygiene (WP-10, 11)        | Completed | Zero double-counting, non-blocking telemetry, `withStatementTimeout` on hot path        | `src/services/llm/gateway/index.ts`, `src/services/db/timeout.ts`            |
| Zero Cloud Cost (D26-2)                   | Completed | 100% free-tier preserved, no paid Redis needed or provisioned                           | Free tier preserved across Vercel, Supabase, Cloudflare                      |

### P0 - Multi-user platform (Plan 25) — SHIPPED (WP-00 through WP-21)

Source of truth: [Plan 25](../ImplementationPlans/25.%20multi-user-platform-quotas-billing-and-artful-experience-plan.md). All 22 work packages (WP-00 through WP-21) implemented, tested, and audited. Ready for production stage rollout (S0 Groundwork → S1 Shadow → S2 Accounts → S3 Enforce Free → S4 Billing Test → S5 Billing Live → S6 GA).

| Item                                       | Status    | Acceptance criteria                                                    | Evidence / Artifact                                            |
| ------------------------------------------ | --------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| BYOK repair (WP-03)                        | Completed | User key never touches platform key; tests prove zero platform calls   | `src/services/llm/gateway/index.ts`, `gateway.test.ts`         |
| Metering schema + SQL core (WP-01, 02)     | Completed | Reference SQL migrated; atomic two-phase reservation & settle verified | Migrations `0012`, `0013`, `test/db/metering.sql.test.ts`      |
| Metering services & routes (WP-04, 08, 09) | Completed | `/api/recommend` and `/api/ask` follow lease contract; clarify free    | `src/services/metering/reserve.ts`, `settle.ts`                |
| Auth & device identity (WP-05, 06, 07)     | Completed | Google + email OTP via server routes; graduation; 0 client bundle SDKs | `src/app/auth/*`, `scripts/check-bundle-budget.ts`             |
| Billing & Stripe integration (WP-14)       | Completed | Hosted Checkout, Customer Portal, idempotent inbox & reconciliation    | `src/services/billing/*`, `scripts/billing-reconcile.ts`       |
| UI suite & Quota HUD (WP-15, 17)           | Completed | Brutalist tokens (`rounded-none`), Quota HUD, Auth/Pricing/Account     | `src/components/quota/*`, `src/app/account/*`                  |
| Cross-device history sync (WP-18)          | Completed | Pro session listing, turn retrieval, zero double charge on replay      | `src/app/api/account/sessions/route.ts`, `replay.ts`           |
| Operations surfaces & runbooks (WP-19)     | Completed | `/internal/usage`, `/internal/billing`, 10 alert rules, 12 runbooks    | `scripts/ops-alerts.ts`, `docs/runbooks/*`                     |
| Least-privilege DB role (WP-20)            | Completed | `recsy_app` login role, DDL revoked, internal schemas locked           | Migration `0015`, `docs/deployment/least-privilege-db-role.md` |
| Launch readiness & Go/No-Go (WP-21)        | Completed | Master Go/No-Go checklist, disaster recovery drill, legal build gate   | `docs/launch/readiness-checklist.md`, ADRs 0019–0022           |

### P1 — Actionable (high value, next sprint)

#### Catalog auto-promotion

The catalog foundation can discover and stage recent phones with zero LLM calls,
but intentionally does not promote Wikidata-only rows into `phones`. Structured
imports, complete MobileAPI rows, official OEM enrichment, and
Gemini-enabled Wikipedia/GSMArena enrichment can promote only when
`PhoneSpecSchema` is complete.

| Item                                                                | Acceptance criteria                                                                                                                                      | Difficulty |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Local licensed media caching (needs a licence decision and storage) | Cache only license-approved assets to Supabase Storage, keep remote-only fallback for unknown rights, and prune orphaned media                           | Medium     |
| Hot-launch workflow dispatch (optional; needs a new token)          | Optionally dispatch `ingest-on-new-phone.yml` for newly promoted hot launches behind an env flag; current promotion already sets `next_ingest_at = NULL` | Medium     |

### P3 — Not built, on purpose

| Item                 | Why                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Gemini Pro tie-break | Adds a model call to tied results and spends quota; ties are already shown as ties                                   |
| Score calibration    | Shrinkage toward a prior already exists; price-bracket scaling changes rankings and needs human labels to be checked |

Closed on 2026-12-23: every active phone in a copy of production data had an image, `recommendation_turns` already
stores candidates and picks, and discovery already drops repeated URLs.
