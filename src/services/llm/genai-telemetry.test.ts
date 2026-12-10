/**
 * Tests for the GenAI span helpers (Plan 35 WP-31).
 *
 * Contents: attribute names and omissions, result and error recording on a fake tracer.
 * Used by: vitest.
 */
import type { Attributes, Span, SpanOptions, Tracer } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import {
  genAiRequestAttributes,
  genAiResultAttributes,
  withGenAiSpan,
  type GenAiSpanInfo,
} from './genai-telemetry';

const info: GenAiSpanInfo = {
  operation: 'chat',
  requestModel: 'gemini-test',
  taskClass: 'GROUNDED_SYNTHESIS',
  tier: 'balanced',
};

interface Recorded {
  name: string;
  attributes: Attributes;
  status?: { code: number; message?: string };
  ended: boolean;
}

function fakeTracer(): { tracer: Tracer; spans: Recorded[] } {
  const spans: Recorded[] = [];
  const tracer = {
    startSpan(name: string, options: SpanOptions) {
      const rec: Recorded = { name, attributes: { ...(options.attributes ?? {}) }, ended: false };
      spans.push(rec);
      const span = {
        setAttributes(a: Attributes) {
          Object.assign(rec.attributes, a);
          return span;
        },
        setAttribute(k: string, v: string) {
          rec.attributes[k] = v;
          return span;
        },
        setStatus(s: { code: number; message?: string }) {
          rec.status = s;
          return span;
        },
        end() {
          rec.ended = true;
        },
      };
      return span as unknown as Span;
    },
  } as unknown as Tracer;
  return { tracer, spans };
}

describe('genAi attributes', () => {
  it('uses the GenAI convention keys for model and token counts', () => {
    expect(genAiRequestAttributes(info)).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.request.model': 'gemini-test',
      'recsy.llm.task_class': 'GROUNDED_SYNTHESIS',
    });
    expect(genAiResultAttributes({ responseModel: 'm', inputTokens: 12, outputTokens: 3 })).toEqual(
      {
        'gen_ai.response.model': 'm',
        'gen_ai.usage.input_tokens': 12,
        'gen_ai.usage.output_tokens': 3,
      },
    );
  });

  it('leaves out cost and first-token time when they are not known', () => {
    const a = genAiResultAttributes({
      responseModel: 'm',
      inputTokens: 1,
      outputTokens: 1,
      costMicros: null,
      ttftMs: null,
    });
    expect(Object.keys(a)).not.toContain('recsy.llm.cost_micros');
    expect(Object.keys(a)).not.toContain('recsy.llm.ttft_ms');
  });
});

describe('withGenAiSpan', () => {
  it('records the result on the span and ends it', async () => {
    const { tracer, spans } = fakeTracer();
    const value = await withGenAiSpan(
      info,
      async (finish) => {
        finish({ responseModel: 'gemini-test', inputTokens: 10, outputTokens: 4, ttftMs: 120.4 });
        return 'ok';
      },
      tracer,
    );
    expect(value).toBe('ok');
    expect(spans[0]).toMatchObject({ name: 'chat gemini-test', ended: true });
    expect(spans[0]!.attributes['gen_ai.usage.output_tokens']).toBe(4);
    expect(spans[0]!.attributes['recsy.llm.ttft_ms']).toBe(120);
  });

  it('marks the span as an error, ends it and rethrows', async () => {
    const { tracer, spans } = fakeTracer();
    await expect(
      withGenAiSpan(
        info,
        async () => {
          throw new TypeError('boom');
        },
        tracer,
      ),
    ).rejects.toThrow('boom');
    expect(spans[0]!.ended).toBe(true);
    expect(spans[0]!.status?.code).toBe(2);
    expect(spans[0]!.attributes['error.type']).toBe('TypeError');
  });
});
