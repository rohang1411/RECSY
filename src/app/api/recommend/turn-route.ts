/**
 * Shared handling for the follow-up routes on a stored recommendation turn (Plan 35 WP-43).
 *
 * Contents: `turnRefShape` and `turnRoute`.
 *
 * Notes: same-origin only, rate limited with the session mutation bucket, no LLM call and no quota charge. A turn
 * that does not exist and one owned by someone else both answer 404.
 *
 * Used by: `why-not/route.ts`, `rerank/route.ts`.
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
import { getDb, type AppQueryDb } from '@/services/db/client';
import { requestLogger } from '@/services/logger';
import { consumeSessionRateLimit, hashClientIp } from '@/services/rate-limit';
import { ownerFromIdentity, type SessionOwner } from '@/services/recommender/sessions';

export const turnRefShape = {
  sessionId: z.string().uuid(),
  turnIndex: z.number().int().min(0).max(10_000),
};

export function turnRoute<T extends z.ZodType<{ sessionId: string; turnIndex: number }>>(
  route: string,
  schema: T,
  handle: (
    db: AppQueryDb,
    owner: SessionOwner,
    input: z.infer<T> & { regionCode: string },
  ) => Promise<object | null>,
) {
  return async function POST(request: NextRequest): Promise<NextResponse> {
    const traceId = randomUUID();
    const headers = { 'Cache-Control': 'private, no-store', 'X-Trace-Id': traceId };
    const log = requestLogger({ traceId, route });

    try {
      assertSameOrigin(request);
      const parsed = schema.safeParse(await readRequestJson(request, 4_096));
      if (!parsed.success) {
        throw new AppError('VALIDATION', 'Invalid request', { status: 400 });
      }

      const db = getDb();
      const identity = await resolveRequestIdentity(request, { db });
      const subject =
        identity.userId ??
        (identity.deviceId && !identity.deviceId.startsWith('nocookie:')
          ? identity.deviceId
          : hashClientIp(getRequestClientIp(request)));
      await consumeSessionRateLimit('sessions:mutate', subject, db);

      const body = await handle(db, ownerFromIdentity(identity), {
        ...parsed.data,
        regionCode: request.cookies.get('recsy_region')?.value ?? 'US',
      });
      if (body === null) throw new AppError('NOT_FOUND', 'Not found', { status: 404 });

      return NextResponse.json(body, { status: 200, headers });
    } catch (err) {
      if (isAppError(err)) {
        return NextResponse.json(
          { code: err.code, message: publicErrorMessage(err), traceId },
          { status: err.status, headers },
        );
      }
      log.error({ err }, 'recommendation follow-up failed');
      return NextResponse.json(
        { code: 'INTERNAL', message: 'Internal server error', traceId },
        { status: 500, headers },
      );
    }
  };
}
