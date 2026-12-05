/**
 * Verifies the Gemini provider forces `thinkingBudget: 0` on structured extraction calls.
 * This is a behavior check on the request options only; it makes no claim about token or latency savings.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const mocks = vi.hoisted(() => ({
  createGoogle: vi.fn(() => vi.fn((model: string) => ({ model }))),
  generateObject: vi.fn(),
}));

vi.mock('@ai-sdk/google', () => ({ createGoogleGenerativeAI: mocks.createGoogle }));
vi.mock('ai', () => ({
  generateObject: mocks.generateObject,
  generateText: vi.fn(),
  streamText: vi.fn(),
}));
vi.mock('@/env', () => ({
  env: {
    GEMINI_API_KEY: 'test-key',
    GEMINI_API_KEY_2: undefined,
    GEMINI_API_KEY_3: undefined,
    GEMINI_API_KEY_4: undefined,
    GEMINI_API_KEYS_EXTRA: undefined,
    GEMINI_RATE_LIMIT_PROFILE: 'off',
  },
}));
vi.mock('./usage', () => ({ recordLlmUsageEvent: vi.fn() }));

import { GeminiProvider } from './gemini';

const DummySpecSchema = z.object({
  brand: z.string(),
  model: z.string(),
  battery_mah: z.number(),
  weight_g: z.number(),
  screen_inches: z.number(),
});

describe('Zero-thinking budget for structured extractions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('enforces thinkingBudget: 0 in providerOptions.google for structured extraction calls', async () => {
    const provider = new GeminiProvider();

    mocks.generateObject.mockResolvedValueOnce({
      object: {
        brand: 'Samsung',
        model: 'Galaxy S25 Plus',
        battery_mah: 4900,
        weight_g: 197,
        screen_inches: 6.7,
      },
      usage: {
        inputTokens: 1400,
        outputTokens: 412,
      },
      finishReason: 'stop',
    });

    const result = await provider.structured({
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Extract specs from Wikipedia Infobox' }],
      schema: DummySpecSchema,
      schemaName: 'PhoneSpec',
      schemaDescription: 'Structured phone specification',
    });

    expect(result.value.brand).toBe('Samsung');
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);

    const callArgs = mocks.generateObject.mock.calls[0]![0];
    expect(callArgs.providerOptions).toBeDefined();
    expect(callArgs.providerOptions?.google).toBeDefined();
    expect(callArgs.providerOptions?.google?.thinkingConfig).toEqual({
      thinkingBudget: 0,
    });
  });
});
