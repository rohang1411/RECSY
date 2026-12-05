# AGENTS.md — RECSY v2

Guide for AI agents and new engineers. Keep this file under 150 lines. It lists commands, traps and where to change things.
It is not an architecture essay: for that read `docs/CURRENT_STATE.md`. Do **not** read `docs/context/` or the logs in full; grep them.

RECSY v2 recommends phones and answers phone questions with cited evidence. Stack: Next.js (app router), TypeScript, Drizzle on
Postgres with pgvector, Gemini via `src/services/llm`, Vitest, Playwright. Package manager: pnpm.

## Commands

| Task                      | Command                                                     |
| ------------------------- | ----------------------------------------------------------- |
| Install                   | `pnpm install`                                              |
| Dev server                | `pnpm dev` (port 3000)                                      |
| Typecheck                 | `pnpm typecheck`                                            |
| Lint (ESLint + hygiene)   | `pnpm lint` (runs `pnpm check:consistency`)                 |
| All unit tests            | `pnpm test` (Vitest)                                        |
| One test file             | `pnpm vitest run <path>`                                    |
| DB integration tests      | `pnpm test:db` (needs Postgres, see `vitest.db.config.ts`)  |
| E2E                       | `pnpm e2e` (needs `pnpm build` to succeed)                  |
| Format Markdown / code    | `npx prettier --write <files>`                              |
| Migrations                | `pnpm db:generate`, `pnpm db:migrate`, then `pnpm db:smoke` |
| Retrieval eval (live key) | `pnpm eval:retrieval`                                       |

Area test commands (run these while iterating, then the full suite once before a PR):

- Retrieval: `pnpm vitest run src/services/retrieval`
- Chat and Q&A: `pnpm vitest run src/services/chat`
- Recommender: `pnpm vitest run src/services/recommender`
- Ingestion: `pnpm vitest run src/services/ingest`
- Scorecard: `pnpm vitest run src/services/scorecard`
- Eval: `pnpm vitest run src/services/eval`
- Security and launch checks: `pnpm vitest run test/security`

## Non-obvious rules (each one has bitten this project)

1. **Never write a metric you did not measure.** No percentage, latency, accuracy, token or cost figure in code, tests, docs or
   UI unless a command in your session produced it. Say "not measured" instead. A figure in docs or UI needs a `[run:<runId>]`
   reference to a record in `eval-runs/` (see `docs/eval/README.md`; run the checker with `pnpm check:metrics`).
   Fabricated numbers were added twice; the retracted ones are kept only in
   `docs/Reports/08_RETRACTED_UNMEASURED_METRICS_HISTORY.md` and must not be trusted or copied.
2. **Never make a test pass by asserting on constants**, by changing the expected value to match the output, or by skipping a
   test that checks real behaviour. Fix the code or report the failure.
3. **The repo is public.** No real user data, no scraped corpus, no secrets, no `.env` values in commits.
4. **Env access only through `src/env.ts`.** ESLint forbids `process.env` under `src/`. Add new variables to `.env.example`.
5. **Unit tests must not touch a live database or LLM.** Use `vi.mock` and fake clients. A test that opens a Postgres socket
   is a bug (`test/setup.ts` fails any test that opens a Postgres socket).
6. **Migrations go only through Drizzle**, in `drizzle/migrations/`, with `meta/_journal.json` updated. They are forward-only and
   idempotent (`IF NOT EXISTS`). Never drop a column in a normal migration. Run `pnpm db:smoke` after one.
7. **RLS stays default-deny.** Do not widen access in a migration. Policy SQL lives in `drizzle/rls.sql`.
8. **HTTP headers must be ASCII.** A non-ASCII character in a header fails silently.
9. **No `console.log` in production code.** Use the request-scoped pino logger from `src/services/logger`. Never log raw IPs,
   user text, keys or whole DB rows.
10. **Commits are Conventional Commits** and commitlint rejects scopes that are not in `commitlint.config.mjs` (for example
    `eval` is not allowed; `chat`, `ingest`, `ci`, `docs` are).
11. **Structured Gemini extraction runs with `thinkingBudget: 0`** (`src/services/llm/gemini.ts`). Do not remove it.
12. **Some files use CRLF** (for example `src/services/ingest/orchestrator.ts`, `src/services/retrieval/fts.ts`). Edit them without
    changing line endings, or the diff shows every line as changed.
13. **Every `.ts` / `.tsx` file opens with a JSDoc header** (purpose, contents, notes, used by). Copy `src/services/llm/gemini.ts`.
14. **No production database, no live Stripe actions, no deploys** from an agent session. Billing, keys and secrets are the owner's.
15. **When the docs and the code disagree, trust the code**, then fix or flag the doc.

## Where to change what

| To change                       | Look in                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------- |
| Phone Q&A answer, citations     | `src/services/chat/` (production path: `answer-stream.ts`, `ask-use-case.ts`) |
| Retrieval (vector, FTS, fusion) | `src/services/retrieval/`                                                     |
| Recommendations, ranking        | `src/services/recommender/`                                                   |
| Aspect scorecards               | `src/services/scorecard/`                                                     |
| Ingestion, chunking, embeddings | `src/services/ingest/`                                                        |
| Catalog discovery and promotion | `src/services/catalog/`                                                       |
| LLM providers, gateway, usage   | `src/services/llm/`                                                           |
| Quotas, metering, billing       | `src/services/metering/`, `src/services/billing/`                             |
| Rate limits, abuse              | `src/services/rate-limit/`, `src/services/abuse/`                             |
| Eval harness, simulation        | `src/services/eval/`, `scripts/eval-*.ts`, `docs/eval/README.md`              |
| DB schema and migrations        | `src/services/db/schema.ts`, `drizzle/migrations/`                            |
| API routes                      | `src/app/api/**/route.ts`                                                     |
| Pages and UI                    | `src/app/`, `src/components/`, `src/features/`                                |
| Env variables                   | `src/env.ts`, `.env.example`                                                  |
| CI                              | `.github/workflows/`                                                          |

## Documentation

- Current state, section map, doc rules: `docs/CURRENT_STATE.md`. Old `§N` references are resolved by its section map.
- Area detail: `docs/context/NN-*.md`. History: `docs/context/logs/` (append-only, one file per quarter).
- `docs/RECSY_V2_PROJECT_CONTEXT.md` is only an index stub now. Do not add content to it.
- Update only the doc that owns the facts you changed. Append a change-log entry to the current quarter's log file.
- Decisions: `docs/adr/`. Plans: `docs/ImplementationPlans/`. Audit and findings: `docs/Reports/`.
- Plan 35 (`docs/ImplementationPlans/35. …`) is the current quality and evals plan. Its owner decisions D1 to D8 are the owner's to make.

## Working style

- Read the files a task cites before editing, and confirm the problem still exists.
- Stay inside the task. Note other findings as follow-ups instead of fixing them.
- Run the area tests, then `pnpm typecheck`, `pnpm lint` and the full `pnpm test` once before opening a PR.
- Open PRs as drafts. Each PR description lists what changed, the evidence (command and result) for each acceptance
  criterion, what was not done and why, and follow-ups.
