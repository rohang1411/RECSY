# Ingestion

Fetches reviews and discussions, splits them into passages, embeds and stores them.

**Entry point:** `orchestrator.ts`, run by `pnpm ingest` (one phone) and `pnpm ingest:auto` (scheduled).

**Flow:** an adapter (`adapters/`) discovers and fetches sources, `chunking.ts` splits them, the curator
(`agents/curator.ts`) judges each source, `embedder.ts` embeds, `writer.ts` writes idempotently.

**Watch out**

- One adapter failing must not abort the phone's run.
- `orchestrator.ts` uses CRLF line endings. Keep them.
- Re-ingesting a source can replace its chunk rows, so stored chunk ids can stop resolving.
- Source text is untrusted: see `source-signals.ts` and `pnpm sources:audit`.

**Test:** `pnpm test:ingest`.

See ADRs [0014](../../../docs/adr/0014-automated-ingestion-curation.md) and
[0017](../../../docs/adr/0017-ingestion-resumability-and-intelligent-retry.md).
