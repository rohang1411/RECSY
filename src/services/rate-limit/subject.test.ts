/**
 * @file subject.test.ts
 * A per-caller limit must not be reset by anything the caller chooses.
 *
 * Contents: tests of `rateLimitSubject`.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { rateLimitSubject } from './subject';

const request = (headers: Record<string, string>) => ({
  headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
});

describe('rateLimitSubject', () => {
  const edge = { 'x-vercel-forwarded-for': '203.0.113.7' };

  it('is the same for one address whatever cookie or forwarded header the caller sends', () => {
    const plain = rateLimitSubject(request(edge), null);
    const forged = rateLimitSubject(
      request({ ...edge, cookie: 'recsy_did=new', 'cf-connecting-ip': '198.51.100.9' }),
      null,
    );

    expect(forged).toBe(plain);
  });

  it('differs between addresses', () => {
    expect(rateLimitSubject(request(edge), null)).not.toBe(
      rateLimitSubject(request({ 'x-vercel-forwarded-for': '203.0.114.8' }), null),
    );
  });

  it('is the account for a signed-in user', () => {
    expect(rateLimitSubject(request(edge), 'user-1')).toBe('user-1');
  });
});
