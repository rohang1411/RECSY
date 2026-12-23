# Architecture Decision Records (ADRs)

This directory documents key architectural decisions for RECSY.

| ADR                                                                   | Title                                                       | Status   | Date       |
| --------------------------------------------------------------------- | ----------------------------------------------------------- | -------- | ---------- |
| [0001](./0001-stack.md)                                               | Next.js App Router, Tailwind, TypeScript, Supabase Stack    | Accepted | 2026-05-19 |
| [0002](./0002-design-tokens.md)                                       | Editorial Brutalist Design Tokens and Dark Theme            | Accepted | 2026-05-19 |
| [0003](./0003-ingestion-typescript.md)                                | Ingestion and Spec Scraping in TypeScript                   | Accepted | 2026-05-19 |
| [0004](./0004-hybrid-retrieval.md)                                    | Hybrid Dense + Sparse Retrieval with pgvector & BM25        | Accepted | 2026-05-19 |
| [0005](./0005-e2e-and-evaluation.md)                                  | End-to-End Testing and Offline RAG Evaluation Harness       | Accepted | 2026-05-19 |
| [0006](./0006-aspect-scorecard-mvp.md)                                | Multi-Dimensional Aspect Scorecard Extraction               | Accepted | 2026-05-19 |
| [0007](./0007-recommender-mvp.md)                                     | Multi-Turn Conversational Recommender Pipeline              | Accepted | 2026-05-19 |
| [0008](./0008-browse-filters-mvp.md)                                  | Faceted Device Catalog Browser and URL State                | Accepted | 2026-05-19 |
| [0009](./0009-phone-ux-images-compare.md)                             | Visual Device Spec Sheets and Side-by-Side Comparison       | Accepted | 2026-05-19 |
| [0010](./0010-pwa-seo-analytics-compare.md)                           | Progressive Web App Manifest, SEO Meta, and Observability   | Accepted | 2026-05-19 |
| [0011](./0011-phone-qa-scope-images-home-ask-trace.md)                | Grounded Phone QA Q&A Mode and Trace Attribution            | Accepted | 2026-05-19 |
| [0012](./0012-recommender-refine-rank-ui-and-empty-corpus-honesty.md) | Ranker Refinement and Empty Corpus Transparency             | Accepted | 2026-05-19 |
| [0013](./0013-recommender-summary-context-tie-honesty-settings.md)    | Recommender Context Summaries and Tie-Breaking Strategy     | Accepted | 2026-05-19 |
| [0014](./0014-automated-ingestion-curation.md)                        | Automated Video & Editorial Transcript Ingestion Pipeline   | Accepted | 2026-05-19 |
| [0015](./0015-automated-aspect-scorecard.md)                          | Scheduled Batch Aspect Scorecard Generation                 | Accepted | 2026-05-19 |
| [0016](./0016-internal-pipeline-observatory.md)                       | Internal Operational Dashboard & Evaluation UI              | Accepted | 2026-05-19 |
| [0017](./0017-ingestion-resumability-and-intelligent-retry.md)        | Ingestion Checkpointing and Exponential Backoff             | Accepted | 2026-05-19 |
| [0018](./0018-optional-airflow-orchestration.md)                      | Optional Airflow Orchestration for Batch Ingest             | Accepted | 2026-10-15 |
| [0019](./0019-query-metering-leases-and-in-database-atomic-quota.md)  | Query Metering Leases and In-Database Atomic Quota          | Accepted | 2026-10-21 |
| [0020](./0020-identity-and-authentication.md)                         | Identity, Device Identity, and Server-Side Authentication   | Accepted | 2026-10-21 |
| [0021](./0021-billing-architecture.md)                                | Billing Architecture, Webhook Inbox, and Stripe Integration | Accepted | 2026-10-21 |
| [0022](./0022-multi-user-security-posture.md)                         | Multi-User Security Posture and Least-Privilege Access      | Accepted | 2026-10-21 |
| [0023](./0023-api-latency-and-caching-architecture.md)                | API Latency, Token Streaming, and Caching Architecture      | Accepted | 2026-10-24 |
| [0024](./0024-llm-response-cache.md)                                  | LLM response cache                                          | Accepted | 2026-12-23 |
| [0025](./0025-api-rate-limiting.md)                                   | API rate limiting                                           | Accepted | 2026-12-23 |
