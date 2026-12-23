/**
 * Opt-in price-drop and new-review alerts (Plan 35 WP-43).
 *
 * Contents: `alertsEnabled`, `getSubscription`, `subscribe`, `unsubscribe`, `sendAlerts`, `renderAlert`.
 *
 * Notes: a signed-in user follows a phone and gets an email when its recorded price in their region falls below
 * what it was when they opted in (or were last told), or when new sources about it arrive. Estimated prices are
 * ignored, because they move with exchange rates. The feature is off until a real email provider is configured;
 * the fake driver never counts as sent. Before migration 0027 is applied the feature reports itself unavailable.
 *
 * Used by: `src/app/api/account/alerts/route.ts`, `scripts/alerts-send.ts`.
 */
import { sql } from 'drizzle-orm';

import { env } from '@/env';
import type { AppQueryDb } from '@/services/db/client';
import type { EmailDriver, EmailMessage } from '@/services/email/types';
import { logger } from '@/services/logger';

const log = logger.child({ component: 'phone-alerts' });

export function alertsEnabled(): boolean {
  return (
    (env.EMAIL_PROVIDER === 'resend' || env.EMAIL_PROVIDER === 'postmark') &&
    Boolean(env.EMAIL_PROVIDER_API_KEY)
  );
}

export async function getSubscription(
  db: AppQueryDb,
  userId: string,
  phoneSlug: string,
): Promise<boolean> {
  const rows = await db.execute<{ id: string }>(sql`
    SELECT a.id FROM phone_alerts a JOIN phones p ON p.id = a.phone_id
     WHERE a.user_id = ${userId}::uuid AND p.slug = ${phoneSlug};
  `);
  return Array.from(rows).length > 0;
}

/** Follow a phone. Following it again changes nothing. */
export async function subscribe(
  db: AppQueryDb,
  userId: string,
  phoneSlug: string,
  countryCode: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO phone_alerts (user_id, phone_id, country_code, last_price, last_currency)
    SELECT ${userId}::uuid, p.id, ${countryCode}, r.price, r.currency
      FROM phones p
      LEFT JOIN phone_regional_details r
        ON r.phone_id = p.id AND r.country_code = ${countryCode} AND NOT r.is_estimated
     WHERE p.slug = ${phoneSlug}
    ON CONFLICT (user_id, phone_id) DO NOTHING;
  `);
}

export async function unsubscribe(
  db: AppQueryDb,
  userId: string,
  phoneSlug: string,
): Promise<void> {
  await db.execute(sql`
    DELETE FROM phone_alerts a USING phones p
     WHERE p.id = a.phone_id AND p.slug = ${phoneSlug} AND a.user_id = ${userId}::uuid;
  `);
}

export interface AlertRow {
  readonly id: string;
  readonly email: string;
  readonly brand: string;
  readonly model: string;
  readonly slug: string;
  readonly last_price: string | null;
  readonly last_currency: string | null;
  readonly price: string | null;
  readonly currency: string | null;
  readonly new_sources: number;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The email for one followed phone, or null when there is nothing to report. */
export function renderAlert(row: AlertRow, siteUrl: string): EmailMessage | null {
  const lines: string[] = [];
  const now = row.price === null ? NaN : Number(row.price);
  const before = row.last_price === null ? NaN : Number(row.last_price);
  if (row.currency === row.last_currency && now < before) {
    lines.push(`The price fell from ${row.currency} ${before} to ${row.currency} ${now}.`);
  }
  const added = Number(row.new_sources);
  if (added > 0) lines.push(`${added} new source${added === 1 ? '' : 's'} about it.`);
  if (lines.length === 0) return null;

  const name = `${row.brand} ${row.model}`;
  const url = `${siteUrl.replace(/\/$/, '')}/p/${row.slug}`;
  const footer = 'To stop these emails, open that page and turn alerts off.';
  return {
    to: row.email,
    subject: `${name}: ${now < before ? 'price drop' : 'new reviews'}`,
    text: `${name}\n\n${lines.join('\n')}\n\n${url}\n\n${footer}`,
    html: `<p><strong>${escapeHtml(name)}</strong></p>${lines
      .map((l) => `<p>${escapeHtml(l)}</p>`)
      .join('')}<p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p><p>${footer}</p>`,
  };
}

/** Email every follower with something new, and move their marker only when the email was accepted. */
export async function sendAlerts(
  db: AppQueryDb,
  driver: EmailDriver,
  siteUrl: string,
  options: { readonly dryRun?: boolean } = {},
): Promise<{ readonly due: number; readonly sent: number; readonly failed: number }> {
  const rows = await db.execute<AlertRow & Record<string, unknown>>(sql`
    SELECT a.id, u.email, p.brand, p.model, p.slug, a.last_price, a.last_currency, r.price, r.currency,
           (SELECT count(*)::int FROM sources s
             WHERE s.phone_id = a.phone_id AND s.created_at > a.checked_at) AS new_sources
      FROM phone_alerts a
      JOIN user_profiles u ON u.id = a.user_id AND u.status = 'active'
      JOIN phones p ON p.id = a.phone_id
      LEFT JOIN phone_regional_details r
        ON r.phone_id = a.phone_id AND r.country_code = a.country_code AND NOT r.is_estimated;
  `);

  let due = 0;
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const message = renderAlert(row, siteUrl);
    if (!message) {
      // No price at opt-in, or the region changed currency: start comparing from today's price.
      const stale = row.last_price === null || row.currency !== row.last_currency;
      if (stale && row.price !== null && !options.dryRun) {
        await db.execute(sql`
          UPDATE phone_alerts SET last_price = ${row.price}::numeric, last_currency = ${row.currency}
           WHERE id = ${row.id}::uuid;
        `);
      }
      continue;
    }
    due += 1;
    if (options.dryRun) continue;
    const result = await driver.send(message);
    if (!result.success) {
      failed += 1;
      log.warn({ alertId: row.id }, 'alert email not accepted; will retry next run');
      continue;
    }
    sent += 1;
    await db.execute(sql`
      UPDATE phone_alerts
         SET checked_at = now(),
             last_price = COALESCE(${row.price}::numeric, last_price),
             last_currency = COALESCE(${row.currency}, last_currency)
       WHERE id = ${row.id}::uuid;
    `);
  }
  return { due, sent, failed };
}
