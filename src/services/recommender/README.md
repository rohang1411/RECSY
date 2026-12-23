# Recommender

Ranks catalog phones for a need described in plain words.

**Entry points:** `runRecommendationPipeline` in `run-recommendation.ts`, wrapped for `POST /api/recommend` by
`recommend-use-case.ts`.

**Flow:** refuse requests that are not about phones (`domain-gate.ts`), extract structured requirements with a model
(`extract-requirements.ts`), then rank without one: hard filters and aspect scores (`match.ts`, `hard-features.ts`),
and a trace of why each pick ranked (`recommend-trace.ts`).

**Watch out**

- A missing spec is "unknown", not "no". Unconfirmed must-haves are reported, not assumed.
- Follow-ups on a stored turn (`turn-tools.ts`, `why-not.ts`, `constraints.ts`) re-run the ranker and call no model.
- Sessions live in `sessions/`; a session is readable only by its owner.

**Test:** `pnpm test:recommender`. **Measure:** `pnpm eval:recommender`.

See ADR [0007](../../../docs/adr/0007-recommender-mvp.md).
