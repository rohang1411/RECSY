# Scorecard

Scores each phone on seven aspects from its stored passages, with quotes as evidence.

**Entry points:** `agent.ts`, run by `pnpm scorecard:run` (one phone) and `pnpm scorecard:auto` (scheduled).

**Flow:** build one retrieval query per aspect (`query-build.ts`), cap how much one voice or a paid source
contributes (`evidence-caps.ts`), ask a model for a score and evidence (`extraction-schema.ts`), check the cited
passage ids, and upsert the `aspects` row.

**Watch out**

- `staleness.ts` decides whether a phone needs re-scoring. Each row records the scorer model and prompt hash.
- Scores are model judgements of review text. `pnpm eval:scorecard` measures how repeatable they are.

**Test:** `pnpm test:scorecard`.

See ADR [0015](../../../docs/adr/0015-automated-aspect-scorecard.md).
