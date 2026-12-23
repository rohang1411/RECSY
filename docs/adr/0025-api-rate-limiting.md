# ADR 0025 — API rate limiting

Date: 2026-12-23
Status: Accepted (records behaviour already in `src/services/rate-limit/`)

## Context

Public routes spend shared free-tier quota, so one caller must not be able to take all of it. This is separate
from the polite-request limiter that ingestion uses towards other sites.

## Decision

- **Store:** counters in the Postgres table `rate_limits`, keyed by subject and window.
- **Window:** fixed one-minute windows for admission (not a sliding window).
- **Limits per minute:** the values live in code and are the source of truth.

  | Route            | Per IP (`src/lib/constants.ts`) | Per user (`metering/rate-limit-user.ts`) | Per device (`abuse/rate-limit-device.ts`) |
  | ---------------- | ------------------------------- | ---------------------------------------- | ----------------------------------------- |
  | `/api/ask`       | 30                              | 20                                       | 25                                        |
  | `/api/recommend` | 24                              | 12                                       | 15                                        |

  Other routes (sessions, BYOK key test, CSP reports and others) have their own limits next to
  `consume.ts` and their callers.

- **One round trip:** admission increments all applicable counters in one statement (a platform flag restores
  the separate calls). Limits are checked in the order IP, user, device.
- **Privacy:** IP addresses are hashed before they are stored.
- **Failure:** if the store errors, the request is allowed and the error is counted and logged.
- **Response:** on ask and recommend, status 429 with `Retry-After: 60` and
  `{"code":"RATE_LIMITED","message":"Too many requests"}`.

## Consequences

- A caller can send up to twice the limit across a window boundary.
- A database outage removes this protection; quota leases and provider limits still apply.
- Rows older than 24 hours are removed by `scripts/db-prune.ts`.

## Alternatives considered

- Redis: another service to run and pay for. `RateLimitStore` leaves room for it.
- Per-process memory: does not hold across serverless instances.
