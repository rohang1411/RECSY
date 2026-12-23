/**
 * /api/account/alerts — follow a phone for price-drop and new-review emails (Plan 35 WP-43).
 *
 * Contents: GET (state for the button), POST (follow), DELETE (stop).
 *
 * Notes: signed-in users only; writes require a same-origin request. Reports `available: false` when no email
 * provider is configured or migration 0027 is not applied, so the button stays hidden.
 *
 * Used by: `src/app/p/[slug]/phone-alert-button.tsx`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { AppError, isAppError, publicErrorMessage } from '@/lib/errors';
import { getActiveRegion } from '@/lib/get-active-region';
import { readRequestJson } from '@/lib/request-json';
import { assertSameOrigin } from '@/lib/same-origin';
import { alertsEnabled, getSubscription, subscribe, unsubscribe } from '@/services/alerts/alerts';
import { isMissingTable } from '@/services/alerts/missing-table';
import { requireUser } from '@/services/auth/profile';
import { getDb } from '@/services/db/client';
import { logger } from '@/services/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const slugSchema = z.string().regex(/^[a-z0-9-]{1,120}$/);
const headers = { 'Cache-Control': 'private, no-store' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

function parseSlug(value: unknown): string {
  const parsed = slugSchema.safeParse(value);
  if (!parsed.success) throw new AppError('VALIDATION', 'Unknown phone', { status: 400 });
  return parsed.data;
}

function failure(err: unknown): NextResponse {
  if (isMissingTable(err)) return reply({ available: false });
  if (isAppError(err)) {
    return reply({ code: err.code, message: publicErrorMessage(err) }, err.status);
  }
  logger.error({ err, route: '/api/account/alerts' }, 'phone alert request failed');
  return reply({ code: 'INTERNAL', message: 'Could not update the alert' }, 500);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    if (!alertsEnabled()) return reply({ available: false });
    const slug = parseSlug(request.nextUrl.searchParams.get('phone'));
    const db = getDb();
    const identity = await requireUser(request, { db });
    return reply({
      available: true,
      subscribed: await getSubscription(db, identity.userId!, slug),
    });
  } catch (err) {
    // Signed-out visitors simply do not see the button.
    if (isAppError(err) && err.status === 401) return reply({ available: false });
    return failure(err);
  }
}

async function change(request: NextRequest, follow: boolean): Promise<NextResponse> {
  try {
    assertSameOrigin(request);
    if (!alertsEnabled()) return reply({ available: false });
    const db = getDb();
    const identity = await requireUser(request, { db });
    const body = (await readRequestJson(request, 1024)) as { phone?: unknown };
    const slug = parseSlug(body?.phone);
    if (follow) await subscribe(db, identity.userId!, slug, (await getActiveRegion()).countryCode);
    else await unsubscribe(db, identity.userId!, slug);
    return reply({ available: true, subscribed: follow });
  } catch (err) {
    return failure(err);
  }
}

export const POST = (request: NextRequest) => change(request, true);
export const DELETE = (request: NextRequest) => change(request, false);
