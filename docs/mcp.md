# Remote MCP server

`POST /api/mcp` lets an AI agent use RECSY's catalog and reviews over the Model Context Protocol. It speaks the
2026-07-28 Streamable HTTP transport statelessly and also answers clients of the 2025 revisions, without sessions.

## Turn it on

1. Set `MCP_API_KEYS` to one or more random keys of at least 32 characters, comma separated, for example from
   `openssl rand -hex 32`. Without a valid key the route answers 404.
2. Optionally set `MCP_LLM_CALLS_PER_DAY`, the per-key daily allowance for the two tools that call a model.

## Connect

Point an MCP client at `https://<your-domain>/api/mcp` with the header `Authorization: Bearer <key>`.
OAuth is not supported yet, so clients that only offer OAuth cannot connect.

## Tools

| Tool               | What it returns                                                   | Calls a model |
| ------------------ | ----------------------------------------------------------------- | ------------- |
| `ask_about_phone`  | An answer from reviews, with the cited passages and their sources | yes           |
| `recommend_phones` | Ranked picks with cited reviewer quotes, or a clarifying question | yes           |
| `compare_phones`   | Specs, prices and scorecards of two or three phones               | no            |
| `get_scorecard`    | Aspect scores with confidence, counts and cited quotes            | no            |

Phones can be named by slug or by name. Prices use the `region` argument (default `US`).

## Limits and data

- A key may make 60 requests a minute. Model tools also stop when the platform kill switch is on or capacity is shed.
- MCP calls are not written to the per-user quota ledger, because a key has no user account.
- Questions sent to the model tools go to the configured model provider, as on the website. Their text is not logged
  or stored by this route.

## Evaluate

`pnpm eval:mcp` asks a model to choose a tool for thirty hand-written tasks and scores the choice. It needs a model
key and makes thirty calls. No result has been recorded yet.

The older local stdio server (`pnpm mcp:server`) is separate and unchanged.
