import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OpenAiCompatibleAdapter } from './openai-compatible';

describe('OpenAiCompatibleAdapter', () => {
  const adapter = new OpenAiCompatibleAdapter({
    providerId: 'test-groq',
    baseUrl: 'https://api.groq.com/openai/v1',
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('performs chat completions successfully and extracts tokens', async () => {
    const mockResponse = {
      choices: [{ message: { content: 'Pixel 9 Pro has 16GB RAM.' } }],
      usage: { prompt_tokens: 15, completion_tokens: 8 },
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(mockResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const result = await adapter.chat(
      {
        model: 'llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'Tell me about Pixel 9 Pro' }],
      },
      'llama-3.1-8b-instant',
      'gsk_test_api_key',
    );

    expect(result.text).toBe('Pixel 9 Pro has 16GB RAM.');
    expect(result.usage).toEqual({ tokensIn: 15, tokensOut: 8 });
    expect(result.model).toBe('llama-3.1-8b-instant');
  });

  it('parses structured output and validates against Zod schema', async () => {
    const mockOutput = '```json\n{"brand": "Samsung", "battery": 5000, }\n```';
    const mockResponse = {
      choices: [{ message: { content: mockOutput } }],
      usage: { prompt_tokens: 30, completion_tokens: 12 },
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(mockResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const schema = z.object({
      brand: z.string(),
      battery: z.number(),
    });

    const result = await adapter.structured(
      {
        model: 'llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'Extract spec' }],
        schema,
        schemaName: 'Spec',
      },
      'llama-3.1-8b-instant',
      'gsk_test_api_key',
    );

    expect(result.value).toEqual({ brand: 'Samsung', battery: 5000 });
    expect(result.attempts).toBe(1);
  });

  it('throws LlmError on HTTP 429 with retryable flag', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Rate limit reached', { status: 429 }),
    );

    await expect(
      adapter.chat(
        { model: 'llama-3.1-8b-instant', messages: [{ role: 'user', content: 'hello' }] },
        'llama-3.1-8b-instant',
        'gsk_test_key',
      ),
    ).rejects.toThrow(/Rate limit exceeded \(429\)/);
  });

  it.each([
    ['openai/gpt-oss-20b', 'low'],
    ['qwen/qwen4-35b-a3b', undefined],
  ])('sends the reasoning effort that %s needs', async (model, effort) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
      }),
    );

    await adapter.chat({ model, messages: [{ role: 'user', content: 'hi' }] }, model, 'gsk_test');

    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe(effort);
  });

  it('tells the model the field names of a structured reply', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"tool":"x"}' } }] }), {
        status: 200,
      }),
    );

    await adapter.structured(
      {
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        schema: z.object({ tool: z.string() }),
        schemaName: 'ToolChoice',
      },
      'm',
      'gsk_test',
    );

    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as {
      messages: Array<{ content: string }>;
    };
    expect(body.messages[0]!.content).toContain('"required":["tool"]');
  });

  it('keeps the status of a rate limit on a structured call, without a repair attempt', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('slow down', { status: 429 }));

    await expect(
      adapter.structured(
        {
          model: 'm',
          messages: [{ role: 'user', content: 'hi' }],
          schema: z.object({ tool: z.string() }),
          schemaName: 'ToolChoice',
        },
        'm',
        'gsk_test',
      ),
    ).rejects.toMatchObject({ context: { status: 429 } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
