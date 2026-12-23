/**
 * POST /api/mcp — remote MCP server over Streamable HTTP (Plan 35 WP-41).
 *
 * Serves the 2026-07-28 revision statelessly through the official SDK, and answers clients of the 2025 revisions
 * without sessions. Off (404) until `MCP_API_KEYS` holds a key. Each request checks, in order: the `Origin`
 * header, the API key, the per-key rate limit. No cookies are read, so there is nothing for a cross-site page to
 * ride on.
 */
import { randomUUID } from 'node:crypto';

import { createMcpHandler, originValidationResponse } from '@modelcontextprotocol/server';

import { env } from '@/env';
import { RateLimitError } from '@/lib/errors';
import { getDb } from '@/services/db/client';
import { getLlm } from '@/services/llm';
import { requestLogger } from '@/services/logger';
import { authenticateMcpRequest, parseMcpKeys } from '@/services/mcp/remote/auth';
import { consumeMcpModelBudget, consumeMcpRequestLimit } from '@/services/mcp/remote/limits';
import { createRecsyMcpServer } from '@/services/mcp/remote/tools';
import { createHybridRetriever } from '@/services/retrieval/factory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BODY_BYTES = 32_768;

let retriever: ReturnType<typeof createHybridRetriever> | null = null;

const refuse = (status: number, message: string, headers: Record<string, string> = {}): Response =>
  Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32000, message } },
    { status, headers: { 'Cache-Control': 'no-store', ...headers } },
  );

export async function POST(request: Request): Promise<Response> {
  const keys = parseMcpKeys(env.MCP_API_KEYS);
  if (keys.length === 0) return refuse(404, 'Not found');

  const badOrigin = originValidationResponse(request, [new URL(env.NEXT_PUBLIC_SITE_URL).hostname]);
  if (badOrigin) return badOrigin;

  const caller = authenticateMcpRequest(request, keys);
  if (!caller) return refuse(401, 'Unauthorized', { 'WWW-Authenticate': 'Bearer' });

  const log = requestLogger({ traceId: randomUUID(), route: 'POST /api/mcp' }).child({
    mcpKey: caller.keyId,
  });
  const db = getDb();

  try {
    await consumeMcpRequestLimit(db, caller.keyId);
  } catch (err) {
    if (!(err instanceof RateLimitError)) throw err;
    return refuse(429, 'Rate limit exceeded', { 'Retry-After': '60' });
  }

  const handler = createMcpHandler(
    () =>
      createRecsyMcpServer({
        db,
        log,
        llm: getLlm,
        retriever: () => (retriever ??= createHybridRetriever()),
        spendModelBudget: () => consumeMcpModelBudget(db, caller.keyId),
      }),
    {
      responseMode: 'json',
      maxRequestBodySize: MAX_BODY_BYTES,
      onerror: (err) => log.warn({ err: err.message }, 'mcp protocol error'),
    },
  );
  return handler.fetch(request);
}

/** Stateless serving has no session to open or end. */
function methodNotAllowed(): Response {
  return refuse(405, 'Method not allowed', { Allow: 'POST' });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
