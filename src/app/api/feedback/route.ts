/**
 * POST /api/feedback: rate a Q&A answer or a recommendation pick (Plan 35 WP-43).
 *
 * Contents: one handler for both targets.
 *
 * Notes: same-origin only, rate limited with the session mutation bucket, no quota charge. A target that does not
 * exist and one owned by someone else both answer 404.
 *
 * Used by: `AnswerFeedback` and `PickFeedback` in `src/components/feedback/`.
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
import {
  FEEDBACK_REASONS,
  submitAnswerFeedback,
  submitPickFeedback,
} from '@/services/feedback/feedback';
import { requestLogger } from '@/services/logger';
import { consumeSessionRateLimit, hashClientIp } from '@/services/rate-limit';
import { ownerFromIdentity } from '@/services/recommender/sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const rating = z.enum(['up', 'down']);
const bodySchema = z.discriminatedUnion('target', [
  z.object({
    target: z.literal('answer'),
    queryId: z.string().uuid(),
    rating,
    reason: z.enum(FEEDBACK_REASONS).optional(),
    sentence: z.string().trim().max(500).optional(),
  }),
  z.object({
    target: z.literal('pick'),
    sessionId: z.string().uuid(),
    turnIndex: z.number().int().min(0).max(10_000),
    phoneId: z.string().uuid(),
    rating,
  }),
]);

export async function POST(request: NextRequest): Promise<NextResponse> {
  const traceId = randomUUID();
  const headers = { 'Cache-Control': 'no-store', 'X-Trace-Id': traceId };
  const log = requestLogger({ traceId, route: 'POST /api/feedback' });

  try {
    assertSameOrigin(request);
    const parsed = bodySchema.safeParse(await readRequestJson(request, 4_096));
    if (!parsed.success) {
      throw new AppError('VALIDATION', 'Invalid feedback', { status: 400 });
    }

    const db = getDb();
    const identity = await resolveRequestIdentity(request, { db });
    const subject =
      identity.userId ??
      (identity.deviceId && !identity.deviceId.startsWith('nocookie:')
        ? identity.deviceId
        : hashClientIp(getRequestClientIp(request)));
    await consumeSessionRateLimit('sessions:mutate', subject, db);

    const body = parsed.data;
    const saved =
      body.target === 'answer'
        ? await submitAnswerFeedback(db, { ...body, userId: identity.userId })
        : await submitPickFeedback(db, ownerFromIdentity(identity), body);
    if (!saved) throw new AppError('NOT_FOUND', 'Not found', { status: 404 });

    return NextResponse.json({ ok: true }, { status: 200, headers });
  } catch (err) {
    if (isAppError(err)) {
      return NextResponse.json(
        { code: err.code, message: publicErrorMessage(err), traceId },
        { status: err.status, headers },
      );
    }
    log.error({ err }, 'failed to save feedback');
    return NextResponse.json(
      { code: 'INTERNAL', message: 'Internal server error', traceId },
      { status: 500, headers },
    );
  }
}
