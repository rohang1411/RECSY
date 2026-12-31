/**
 * Streaming key fail-over in the Gemini provider.
 *
 * Contents: a quota error before the first text moves to the next key; anything after the first text does not.
 *
 * Notes: `ai` and the Google client are faked, so no request leaves the process.
 *
 * Used by: `pnpm test`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  streamText: vi.fn(),
  used: [] as string[],
}));
vi.mock('ai', () => ({ streamText: mocks.streamText }));
vi.mock('@ai-sdk/google', () => ({
  createGoogleGenerativeAI:
    ({ apiKey }: { apiKey: string }) =>
    () =>
      apiKey,
}));
vi.mock('@/env', () => ({
  env: {
    GEMINI_API_KEY: 'first',
    GEMINI_API_KEY_2: 'second',
    GEMINI_RATE_LIMIT_PROFILE: 'off',
  },
}));
vi.mock('./usage', () => ({ recordLlmUsageEvent: vi.fn() }));

import { GeminiProvider } from './gemini';

const quota = new Error('RESOURCE_EXHAUSTED: quota exceeded');
type Part = { type: 'text-delta'; text: string } | { type: 'error'; error: unknown };

/** Each key replays its own parts. */
function serve(byKey: Record<string, Part[]>) {
  mocks.streamText.mockImplementation(({ model }: { model: string }) => {
    mocks.used.push(model);
    return {
      fullStream: (async function* () {
        yield* byKey[model] ?? [];
      })(),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    };
  });
}

async function read(provider: GeminiProvider): Promise<string> {
  let text = '';
  for await (const delta of provider.chatStream({
    model: 'm',
    messages: [{ role: 'user', content: 'q' }],
  })) {
    if (delta.type === 'text-delta') text += delta.textDelta;
  }
  return text;
}

describe('Gemini stream key fail-over', () => {
  beforeEach(() => {
    mocks.used.length = 0;
    mocks.streamText.mockReset();
  });

  it('answers from the next key when the first is out of quota, and stays on it', async () => {
    serve({
      first: [{ type: 'error', error: quota }],
      second: [{ type: 'text-delta', text: 'ok' }],
    });
    const provider = new GeminiProvider();
    await expect(read(provider)).resolves.toBe('ok');
    await expect(read(provider)).resolves.toBe('ok');
    expect(mocks.used).toEqual(['first', 'second', 'second']);
  });

  it('does not retry once text has been sent', async () => {
    serve({
      first: [
        { type: 'text-delta', text: 'half' },
        { type: 'error', error: quota },
      ],
      second: [{ type: 'text-delta', text: 'ok' }],
    });
    await expect(read(new GeminiProvider())).rejects.toThrow('Gemini stream error');
    expect(mocks.used).toEqual(['first']);
  });

  it('does not retry an error that is not about quota', async () => {
    serve({ first: [{ type: 'error', error: new Error('bad request') }] });
    await expect(read(new GeminiProvider())).rejects.toThrow('Gemini stream error');
    expect(mocks.used).toEqual(['first']);
  });

  it('says every key is exhausted after trying each once', async () => {
    serve({
      first: [{ type: 'error', error: quota }],
      second: [{ type: 'error', error: quota }],
    });
    await expect(read(new GeminiProvider())).rejects.toThrow('all configured API keys exhausted');
    expect(mocks.used).toEqual(['first', 'second']);
  });
});
