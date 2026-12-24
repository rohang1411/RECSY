/**
 * @file cascade-executor.abort.test.ts
 * What an aborted request does to the model cascade.
 *
 * Contents: non-streaming and structured calls stop at the abort; a reader leaving does not count against a
 * provider; a deadline does.
 *
 * Used by: Vitest.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { LlmError, LlmTimeoutError } from '@/lib/errors';

import type { ModelAdapter } from '../adapters/base-adapter';
import { GeminiProvider } from '../gemini';
import { KeyPoolRegistry } from '../keys/key-pool';
import { CascadeExecutor } from './cascade-executor';
import { CircuitBreakerRegistry } from './circuit-breaker';
import { MultiProviderQuotaGovernor } from './quota-governor';
import type { ModelCandidate } from './task-profiles';

const candidates: ModelCandidate[] = [
  { providerId: 'gemini', model: 'primary', maxTokens: 8192, contextWindow: 32768 },
  { providerId: 'groq', model: 'fallback', maxTokens: 4096, contextWindow: 8192 },
];

describe('CascadeExecutor with an aborted request', () => {
  let gemini: GeminiProvider;
  let breakers: CircuitBreakerRegistry;
  let executor: CascadeExecutor;
  let groq: ModelAdapter;

  beforeEach(() => {
    vi.restoreAllMocks();
    gemini = new GeminiProvider({ recordUsage: false });
    breakers = new CircuitBreakerRegistry();
    const keyPool = new KeyPoolRegistry();
    const governor = new MultiProviderQuotaGovernor();
    vi.spyOn(governor, 'acquire').mockResolvedValue(true);
    vi.spyOn(keyPool, 'getKeysForProvider').mockImplementation((provider) =>
      provider === 'groq'
        ? [
            {
              id: 'g1',
              providerId: 'groq',
              apiKey: 'test',
              keyIndex: 0,
              rpmLimit: 30,
              rpdLimit: 100,
            },
          ]
        : [],
    );
    executor = new CascadeExecutor(gemini, keyPool, breakers, governor);
    groq = (
      executor as unknown as { openAiAdapters: Map<string, ModelAdapter> }
    ).openAiAdapters.get('groq')!;
  });

  /** Makes the primary abort the request with `reason` and then fail, on every call path. */
  function abortingPrimary(controller: AbortController, reason: unknown) {
    const fail = () => {
      controller.abort(reason);
      return new LlmError('aborted', {});
    };
    vi.spyOn(gemini, 'chat').mockImplementation(async () => {
      throw fail();
    });
    vi.spyOn(gemini, 'structured').mockImplementation(async () => {
      throw fail();
    });
    vi.spyOn(gemini, 'chatStream').mockImplementation(async function* () {
      throw fail();
    });
  }

  it('does not try another model for a chat call once the request is aborted', async () => {
    const controller = new AbortController();
    abortingPrimary(controller, new LlmTimeoutError('deadline'));
    const fallback = vi.spyOn(groq, 'chat');

    await expect(
      executor.executeChat({ model: 'm', messages: [], signal: controller.signal }, candidates),
    ).rejects.toThrow('aborted');

    expect(fallback).not.toHaveBeenCalled();
    expect(gemini.chat).toHaveBeenCalledTimes(1);
  });

  it('does not try another model for a structured call once the request is aborted', async () => {
    const controller = new AbortController();
    abortingPrimary(controller, new LlmTimeoutError('deadline'));
    const fallback = vi.spyOn(groq, 'structured');

    await expect(
      executor.executeStructured(
        {
          model: 'm',
          messages: [],
          schema: z.object({}),
          schemaName: 'x',
          signal: controller.signal,
        },
        candidates,
      ),
    ).rejects.toThrow('aborted');

    expect(fallback).not.toHaveBeenCalled();
    expect(gemini.structured).toHaveBeenCalledTimes(1);
  });

  async function streamThreeTimes(reason: unknown) {
    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      abortingPrimary(controller, reason);
      await expect(async () => {
        for await (const _ of executor.executeStream(
          { model: 'm', messages: [], signal: controller.signal },
          candidates,
        )) {
          // no output expected
        }
      }).rejects.toThrow('aborted');
    }
    return breakers.getBreaker('gemini:primary').getState();
  }

  it('does not count a reader who leaves against the model', async () => {
    expect(await streamThreeTimes(new DOMException('client closed', 'AbortError'))).toBe('CLOSED');
  });

  it('still counts a deadline against the slow model', async () => {
    expect(await streamThreeTimes(new LlmTimeoutError('First-delta deadline exceeded'))).toBe(
      'OPEN',
    );
  });
});
