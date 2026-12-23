/**
 * POST /api/recommend/why-not: explain why a named phone is not among a turn's picks (Plan 35 WP-43).
 *
 * Contents: one handler.
 *
 * Notes: same-origin only, rate limited with the session mutation bucket, no LLM call and no quota charge. A turn
 * that does not exist and one owned by someone else both answer 404.
 *
 * Used by: `WhyNot` in `src/components/recommend/`.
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
import { whyNotForTurn } from '@/services/recommender/why-not-turn';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  sessionId: z.string().uuid(),
  turnIndex: z.number().int().min(0).max(10_000),
  phone: z.string().trim().min(2).max(80),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const traceId = randomUUID();
  const headers = { 'Cache-Control': 'private, no-store', 'X-Trace-Id': traceId };
  const log = requestLogger({ traceId, route: 'POST /api/recommend/why-not' });

  try {
    assertSameOrigin(request);
    const parsed = bodySchema.safeParse(await readRequestJson(request, 1_024));
    if (!parsed.success) {
      throw new AppError('VALIDATION', 'Name a phone to compare', { status: 400 });
    }

    const db = getDb();
    const identity = await resolveRequestIdentity(request, { db });
    const subject =
      identity.userId ??
      (identity.deviceId && !identity.deviceId.startsWith('nocookie:')
        ? identity.deviceId
        : hashClientIp(getRequestClientIp(request)));
    await consumeSessionRateLimit('sessions:mutate', subject, db);

    const answer = await whyNotForTurn(db, ownerFromIdentity(identity), {
      ...parsed.data,
      regionCode: request.cookies.get('recsy_region')?.value ?? 'US',
    });
    if (answer === null) throw new AppError('NOT_FOUND', 'Not found', { status: 404 });

    return NextResponse.json({ answer }, { status: 200, headers });
  } catch (err) {
    if (isAppError(err)) {
      return NextResponse.json(
        { code: err.code, message: publicErrorMessage(err), traceId },
        { status: err.status, headers },
      );
    }
    log.error({ err }, 'failed to explain a missing pick');
    return NextResponse.json(
      { code: 'INTERNAL', message: 'Internal server error', traceId },
      { status: 500, headers },
    );
  }
}
