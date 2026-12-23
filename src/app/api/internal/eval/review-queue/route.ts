/**
 * GET / POST /api/internal/eval/review-queue: list cases waiting for review and record a verdict (Plan 35 WP-16).
 *
 * Contents: `GET` and `POST`.
 *
 * Notes: guarded by the eval access token, because it returns user questions.
 *
 * Used by: `src/app/internal/eval/review/review-client.tsx`.
 */
import { z } from 'zod';

import { readRequestJson } from '@/lib/request-json';
import { getDb } from '@/services/db/client';
import { evalAccessError } from '@/services/eval/access';
import { listReviewItems, recordVerdict } from '@/services/eval/online/review-queue';
import { logger } from '@/services/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = logger.child({ route: '/api/internal/eval/review-queue' });
const headers = { 'Cache-Control': 'private, no-store' };

const verdictSchema = z.object({
  id: z.string().uuid(),
  verdict: z.enum(['good', 'bad', 'skip']),
  tag: z.string().trim().max(60).optional(),
});

export async function GET(request: Request): Promise<Response> {
  const denied = evalAccessError(request);
  if (denied) return denied;
  try {
    return Response.json({ items: await listReviewItems(getDb()) }, { headers });
  } catch (err) {
    log.error({ err }, 'could not list review items');
    return Response.json(
      { error: 'Review queue unavailable (is migration 0026 applied?)' },
      { status: 500, headers },
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  const denied = evalAccessError(request);
  if (denied) return denied;
  try {
    const parsed = verdictSchema.safeParse(await readRequestJson(request, 1_024));
    if (!parsed.success) return Response.json({ error: 'Invalid verdict' }, { status: 400 });
    const saved = await recordVerdict(getDb(), parsed.data);
    return Response.json({ ok: saved }, { status: saved ? 200 : 404, headers });
  } catch (err) {
    log.error({ err }, 'could not record a verdict');
    return Response.json({ error: 'Could not save the verdict' }, { status: 500, headers });
  }
}
