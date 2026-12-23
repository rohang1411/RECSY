/**
 * /api/share: create (POST) or revoke (DELETE) public links to a recommendation answer (Plan 35 WP-43).
 *
 * Contents: both handlers.
 *
 * Notes: same-origin only, rate limited with the session mutation bucket, no quota charge. The session id travels
 * in the body, not the path. A session that is missing or not the caller's answers 404.
 *
 * Used by: `src/components/share/ShareButton.tsx`.
 */
import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { AppError, isAppError, publicErrorMessage } from '@/lib/errors';
import { getRequestClientIp } from '@/lib/request-ip';
import { readRequestJson } from '@/lib/request-json';
import { assertSameOrigin } from '@/lib/same-origin';
import { resolveRequestIdentity } from '@/services/auth/identity';
import { getDb } from '@/services/db/client';
import { requestLogger } from '@/services/logger';
import { consumeSessionRateLimit, hashClientIp } from '@/services/rate-limit';
import { ownerFromIdentity } from '@/services/recommender/sessions';
import { createShare, revokeShares } from '@/services/share/shares';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  sessionId: z.string().uuid(),
  turnIndex: z.number().int().min(0).max(10_000),
});
const revokeSchema = z.object({ sessionId: z.string().uuid() });

async function handle<T>(
  request: NextRequest,
  schema: z.ZodType<T>,
  run: (body: T, owner: ReturnType<typeof ownerFromIdentity>) => Promise<object | null>,
): Promise<NextResponse> {
  const traceId = randomUUID();
  const headers = { 'Cache-Control': 'private, no-store', 'X-Trace-Id': traceId };
  try {
    assertSameOrigin(request);
    const parsed = schema.safeParse(await readRequestJson(request, 1_024));
    if (!parsed.success) throw new AppError('VALIDATION', 'Invalid request', { status: 400 });

    const identity = await resolveRequestIdentity(request, { db: getDb() });
    const subject =
      identity.userId ??
      (identity.deviceId && !identity.deviceId.startsWith('nocookie:')
        ? identity.deviceId
        : hashClientIp(getRequestClientIp(request)));
    await consumeSessionRateLimit('sessions:mutate', subject, getDb());

    const result = await run(parsed.data, ownerFromIdentity(identity));
    if (!result) throw new AppError('NOT_FOUND', 'Not found', { status: 404 });
    return NextResponse.json(result, { status: 200, headers });
  } catch (err) {
    if (isAppError(err)) {
      return NextResponse.json(
        { code: err.code, message: publicErrorMessage(err), traceId },
        { status: err.status, headers },
      );
    }
    requestLogger({ traceId, route: '/api/share' }).error({ err }, 'share request failed');
    return NextResponse.json(
      { code: 'INTERNAL', message: 'Internal server error', traceId },
      { status: 500, headers },
    );
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return handle(request, createSchema, async (body, owner) => {
    const share = await createShare(getDb(), owner, body.sessionId, body.turnIndex);
    return share && { path: `/s/${share.token}`, expiresAt: share.expiresAt };
  });
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  return handle(request, revokeSchema, async (body, owner) => ({
    removed: await revokeShares(getDb(), owner, body.sessionId),
  }));
}
