/**
 * Unit tests for the feedback route.
 *
 * Contents: validation, dispatch and the not-found answer.
 * Notes: identity, database, rate limit and the feedback service are mocked.
 * Used by: `pnpm test`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ answer: vi.fn(), pick: vi.fn() }));

vi.mock('@/services/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/services/auth/identity', () => ({
  resolveRequestIdentity: vi.fn(async () => ({ userId: null, deviceId: 'device-1' })),
}));
vi.mock('@/services/rate-limit', () => ({
  consumeSessionRateLimit: vi.fn(),
  hashClientIp: () => 'ip',
}));
vi.mock('@/services/recommender/sessions', () => ({
  ownerFromIdentity: () => ({ kind: 'device', deviceId: 'device-1' }),
}));
vi.mock('@/services/logger', () => ({ requestLogger: () => ({ error: vi.fn() }) }));
vi.mock('@/services/feedback/feedback', () => ({
  FEEDBACK_REASONS: ['wrong_spec', 'unsupported', 'unhelpful', 'other'],
  submitAnswerFeedback: mocks.answer,
  submitPickFeedback: mocks.pick,
}));

import { POST } from './route';

const id = '11111111-1111-4111-8111-111111111111';
const call = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest('http://localhost/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', host: 'localhost', ...headers },
      body: JSON.stringify(body),
    }),
  );

describe('POST /api/feedback', () => {
  beforeEach(() => {
    mocks.answer.mockReset().mockResolvedValue(true);
    mocks.pick.mockReset().mockResolvedValue(true);
  });

  it('stores an answer rating with the caller identity', async () => {
    const res = await call({ target: 'answer', queryId: id, rating: 'down', reason: 'wrong_spec' });
    expect(res.status).toBe(200);
    expect(mocks.answer).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ queryId: id, rating: 'down', userId: null }),
    );
  });

  it('stores a pick rating for the session owner', async () => {
    const res = await call({
      target: 'pick',
      sessionId: id,
      turnIndex: 0,
      phoneId: id,
      rating: 'up',
    });
    expect(res.status).toBe(200);
    expect(mocks.pick).toHaveBeenCalledWith(
      {},
      { kind: 'device', deviceId: 'device-1' },
      expect.objectContaining({ turnIndex: 0, rating: 'up' }),
    );
  });

  it('rejects bad input and cross-origin posts without writing', async () => {
    expect((await call({ target: 'answer', queryId: 'x', rating: 'up' })).status).toBe(400);
    expect(
      (await call({ target: 'answer', queryId: id, rating: 'up' }, { origin: 'https://evil.test' }))
        .status,
    ).toBeGreaterThanOrEqual(400);
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  it('answers 404 when the target is missing or not the caller’s', async () => {
    mocks.answer.mockResolvedValue(false);
    expect((await call({ target: 'answer', queryId: id, rating: 'up' })).status).toBe(404);
  });
});
