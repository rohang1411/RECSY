<!-- not-a-metric:file -->

# Evaluation run records

One JSON file per evaluation run, named `<runId>.json`. A metric quoted in `docs/**`, the README or UI copy must cite its run as `[run:<runId>]` on the same line; `pnpm check:metrics` fails the change when the file is missing or invalid.

Only files produced by an evaluation harness belong here. Never write one by hand, and never add an example record: an invented run is the failure this folder exists to prevent.

Required fields (checked by `scripts/check-metric-provenance.ts`):

| Field         | Meaning                               |
| ------------- | ------------------------------------- |
| `runId`       | Equals the file name without `.json`. |
| `gitSha`      | Commit the harness ran on.            |
| `datasetHash` | Hash of the dataset or split used.    |
| `n`           | Number of cases.                      |
| `metrics`     | Metric values with 95% intervals.     |
| `timestamp`   | ISO 8601 time of the run.             |

Plan 35 WP-04 also expects model IDs, prompt hashes, judge and cost; the harnesses added in WP-11 to WP-14 will write them.

This folder holds the public summary. Held-out test splits and raw logs live in the private eval store (Plan 35 D7), not in this public repository.
