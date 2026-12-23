/**
 * API-key authentication for the remote MCP endpoint (Plan 35 WP-41).
 *
 * Contents: `parseMcpKeys`, `authenticateMcpRequest` and `MIN_MCP_KEY_LENGTH`.
 *
 * Notes: keys come from `MCP_API_KEYS` (comma separated) and are compared as SHA-256 digests in constant time.
 * Shorter values are ignored, so a weak key never opens the endpoint. A key is identified in logs and rate-limit
 * buckets by the first characters of its digest, never by the key itself. OAuth is a later step.
 *
 * Used by: `src/app/api/mcp/route.ts`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export const MIN_MCP_KEY_LENGTH = 32;

export function parseMcpKeys(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key.length >= MIN_MCP_KEY_LENGTH);
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/** The caller's key id when the `Authorization: Bearer` header carries a configured key, otherwise `null`. */
export function authenticateMcpRequest(
  request: Request,
  keys: readonly string[],
): { readonly keyId: string } | null {
  const match = /^Bearer[ ]+(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '');
  if (!match) return null;
  const presented = digest(match[1]!);
  let found = false;
  for (const key of keys) {
    // Every key is compared, so timing does not show which one matched.
    if (timingSafeEqual(digest(key), presented)) found = true;
  }
  return found ? { keyId: presented.toString('hex').slice(0, 12) } : null;
}
