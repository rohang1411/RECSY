/**
 * Tests for price-drop and new-review alerts.
 *
 * Contents: when an email is produced, and that the marker only moves after an accepted send.
 *
 * Notes: fake database and email driver.
 *
 * Used by: `pnpm vitest run src/services/alerts`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { AppQueryDb } from '@/services/db/client';
import { FakeEmailDriver } from '@/services/email/driver';

import { renderAlert, sendAlerts, type AlertRow } from './alerts';

const row: AlertRow = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'a@example.com',
  brand: 'Acme',
  model: '<One>',
  slug: 'acme-one',
  last_price: '500.00',
  last_currency: 'USD',
  price: '450.00',
  currency: 'USD',
  new_sources: 0,
};

describe('renderAlert', () => {
  it('reports a price drop with the page link and escapes the name in HTML', () => {
    const mail = renderAlert(row, 'https://example.com/')!;
    expect(mail.subject).toBe('Acme <One>: price drop');
    expect(mail.text).toContain('from USD 500 to USD 450');
    expect(mail.text).toContain('https://example.com/p/acme-one');
    expect(mail.html).toContain('&lt;One&gt;');
  });

  it.each([
    ['the price rose', { price: '550.00' }],
    ['the currency changed', { currency: 'EUR' }],
    ['there is no recorded price', { price: null }],
    ['no price was recorded at opt-in', { last_price: null }],
  ])('says nothing when %s and no source is new', (_case, over) => {
    expect(renderAlert({ ...row, ...over }, 'https://example.com')).toBeNull();
  });

  it('reports new sources on their own', () => {
    const mail = renderAlert({ ...row, price: '500.00', new_sources: 2 }, 'https://example.com')!;
    expect(mail.subject).toContain('new reviews');
    expect(mail.text).toContain('2 new sources');
  });
});

describe('sendAlerts', () => {
  const db = (rows: AlertRow[]) => {
    const execute = vi.fn().mockResolvedValueOnce(rows).mockResolvedValue([]);
    return { execute, client: { execute } as unknown as AppQueryDb };
  };

  it('moves the marker after an accepted email', async () => {
    const { execute, client } = db([row]);
    const driver = new FakeEmailDriver();
    await expect(sendAlerts(client, driver, 'https://example.com')).resolves.toEqual({
      due: 1,
      sent: 1,
      failed: 0,
    });
    expect(driver.sentMessages).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('records a first price to compare against without emailing', async () => {
    const { execute, client } = db([{ ...row, last_price: null, last_currency: null }]);
    const driver = new FakeEmailDriver();
    await expect(sendAlerts(client, driver, 'https://example.com')).resolves.toMatchObject({
      due: 0,
    });
    expect(driver.sentMessages).toHaveLength(0);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('leaves the marker when the email is refused or in a dry run', async () => {
    const refused = db([row]);
    const driver = { send: vi.fn().mockResolvedValue({ success: false }) };
    await expect(sendAlerts(refused.client, driver, 'https://example.com')).resolves.toMatchObject({
      sent: 0,
      failed: 1,
    });
    expect(refused.execute).toHaveBeenCalledTimes(1);

    const dry = db([row]);
    await sendAlerts(dry.client, driver, 'https://example.com', { dryRun: true });
    expect(driver.send).toHaveBeenCalledTimes(1);
    expect(dry.execute).toHaveBeenCalledTimes(1);
  });
});
