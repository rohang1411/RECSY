# Evaluation

Code behind the `pnpm eval:*` commands. The commands and the workflow are in
[docs/eval/README.md](../../../docs/eval/README.md).

| Folder                                   | Holds                                                      |
| ---------------------------------------- | ---------------------------------------------------------- |
| `gold/`                                  | Query set, pooling, judge labels, adjudication, publishing |
| `retrieval/`, `answers/`, `recommender/` | The three quality harnesses                                |
| `scorecard/`, `simulator/`, `tuning/`    | Scorecard validity, multi-turn users, parameter search     |
| `online/`                                | Review queue, drift alarm, change triggers                 |
| `load/`, `mcp/`                          | HTTP load verdicts, MCP agent tasks                        |
| `private-store/`, `run-record.ts`        | Private data store, call budget, public run records        |

**Rules**

- A figure shown anywhere needs a run record. Do not write one by hand.
- Test-split questions, labels and logs stay in the private store, never in this repository.
- `runners/` and `metrics/supported-answers.ts` are development heuristics, not measures of quality.

**Test:** `pnpm test:eval`.
