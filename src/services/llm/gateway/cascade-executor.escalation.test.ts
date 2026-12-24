/**
 * @file cascade-executor.escalation.test.ts
 * What a low-confidence structured answer and a held-back key do to the cascade.
 *
 * Contents: an unsure answer moves to the next model once, is kept when nothing better comes, and is not counted
 * as a failure; a candidate with no usable key is not counted as a failure either.
 *
 * Used by: Vitest.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { LlmError } from '@/lib/errors';

import type { ModelAdapter } from '../adapters/base-adapter';
import { GeminiProvider } from '../gemini';
import { KeyPoolRegistry, type ProviderKeyEntry } from '../keys/key-pool';
import { CascadeExecutor } from './cascade-executor';
import { CircuitBreakerRegistry } from './circuit-breaker';
import { MultiProviderQuotaGovernor } from './quota-governor';
import type { ModelCandidate } from './task-profiles';

const candidates: ModelCandidate[] = [
  { providerId: 'groq', model: 'small', maxTokens: 4096, contextWindow: 8192 },
  { providerId: 'cerebras', model: 'large', maxTokens: 4096, contextWindow: 8192 },
];

const key = (providerId: string, keyIndex: number): ProviderKeyEntry => ({
  id: `${providerId}-${keyIndex}`,
  providerId: providerId as ProviderKeyEntry['providerId'],
  apiKey: 'test',
  keyIndex,
  rpmLimit: 30,
  rpdLimit: 100,
});

const input = {
  model: 'm',
  messages: [],
  schema: z.object({ confidence: z.number() }),
  schemaName: 'x',
};
const result = (confidence: number) => ({
  value: { confidence },
  usage: { tokensIn: 1, tokensOut: 1 },
  model: 'x',
});

describe('CascadeExecutor escalation', () => {
  let breakers: CircuitBreakerRegistry;
  let executor: CascadeExecutor;
  let governor: MultiProviderQuotaGovernor;
  let gemini: GeminiProvider;
  const adapter = (id: string) =>
    (executor as unknown as { openAiAdapters: Map<string, ModelAdapter> }).openAiAdapters.get(id)!;

  beforeEach(() => {
    vi.restoreAllMocks();
    gemini = new GeminiProvider({ recordUsage: false });
    breakers = new CircuitBreakerRegistry();
    const keyPool = new KeyPoolRegistry();
    governor = new MultiProviderQuotaGovernor();
    vi.spyOn(governor, 'acquire').mockResolvedValue(true);
    vi.spyOn(keyPool, 'getKeysForProvider').mockImplementation((provider) =>
      provider === 'gemini' ? [] : [key(provider, 0), key(provider, 1), key(provider, 2)],
    );
    executor = new CascadeExecutor(gemini, keyPool, breakers, governor);
  });

  it('asks the next model once, without trying other keys of the unsure one', async () => {
    const small = vi.spyOn(adapter('groq'), 'structured').mockResolvedValue(result(0.2) as never);
    const large = vi
      .spyOn(adapter('cerebras'), 'structured')
      .mockResolvedValue(result(0.9) as never);

    const out = await executor.executeStructured(input, candidates);

    expect(small).toHaveBeenCalledTimes(1);
    expect(large).toHaveBeenCalledTimes(1);
    expect(out.value).toEqual({ confidence: 0.9 });
  });

  it('keeps the unsure answer when the next model fails', async () => {
    vi.spyOn(adapter('groq'), 'structured').mockResolvedValue(result(0.2) as never);
    vi.spyOn(adapter('cerebras'), 'structured').mockRejectedValue(new LlmError('down', {}));
    const fallback = vi.spyOn(gemini, 'structured');

    const out = await executor.executeStructured(input, candidates);

    expect(out.value).toEqual({ confidence: 0.2 });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('does not count unsure answers against the model that gave them', async () => {
    vi.spyOn(adapter('groq'), 'structured').mockResolvedValue(result(0.2) as never);
    vi.spyOn(adapter('cerebras'), 'structured').mockResolvedValue(result(0.9) as never);

    for (let i = 0; i < 4; i++) await executor.executeStructured(input, candidates);

    expect(breakers.getBreaker('groq').getState()).toBe('CLOSED');
  });

  it('does not count a candidate that was never called against it', async () => {
    vi.spyOn(governor, 'acquire').mockResolvedValue(false);
    vi.spyOn(gemini, 'structured').mockResolvedValue(result(0.9) as never);
    vi.spyOn(gemini, 'chat').mockResolvedValue({
      text: 'ok',
      usage: { tokensIn: 1, tokensOut: 1 },
      model: 'x',
    } as never);

    for (let i = 0; i < 4; i++) {
      await executor.executeStructured(input, candidates);
      await executor.executeChat({ model: 'm', messages: [] }, candidates);
    }

    expect(breakers.getBreaker('groq').getState()).toBe('CLOSED');
  });
});
