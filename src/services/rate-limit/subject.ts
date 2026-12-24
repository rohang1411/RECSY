/**
 * @file subject.ts
 * Who a per-caller request limit is counted against.
 *
 * Contents: `rateLimitSubject`.
 *
 * Notes: the device cookie is not used. It is a random value the server never signs, so a caller could get a fresh
 * allowance for every request by sending a new one. A signed-in user is counted by account, anyone else by a hash
 * of the address the edge reports.
 *
 * Used by: the session, turn, share and feedback API routes.
 */
import { getRequestClientIp } from '@/lib/request-ip';

import { hashClientIp } from './ip-hash';

export function rateLimitSubject(
  request: { headers: { get: (name: string) => string | null } },
  userId: string | null | undefined,
): string {
  return userId ?? hashClientIp(getRequestClientIp(request));
}
