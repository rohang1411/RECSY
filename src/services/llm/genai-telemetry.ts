/**
 * OpenTelemetry spans for model calls, named after the GenAI semantic conventions (Plan 35 WP-31).
 *
 * Purpose: one span per provider call with the model, token counts, task class and tier, so a trace backend shows what
 *   each answer cost and where its time went.
 * Contents: `genAiRequestAttributes` and `genAiResultAttributes` (pure), `startGenAiSpan`, `withGenAiSpan`.
 * Notes: `@opentelemetry/api` is a no-op until an SDK is registered, so with none registered (local runs, tests) a
 *   span costs a function call. Registering one is a deploy step (`src/instrumentation.ts`, see docs/eval/README.md);
 *   nothing here sends data anywhere. Attribute names follow the convention's `gen_ai.*` keys; `recsy.*` keys are ours.
 *   Prompts and answers are never attached: only ids, counts and timings.
 * Used by: src/services/llm/gateway/index.ts.
 */
import { SpanStatusCode, trace, type Attributes, type Tracer } from '@opentelemetry/api';

export type GenAiOperation = 'chat' | 'stream' | 'structured';

export interface GenAiSpanInfo {
  readonly operation: GenAiOperation;
  /** The model the router planned to call first. The model that answered is set on the span afterwards. */
  readonly requestModel: string;
  readonly taskClass: string;
  readonly tier: string;
}

export interface GenAiResultInfo {
  readonly responseModel: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly ttftMs?: number | null;
  /** List-price equivalent in micro-USD, or null when the model is not in the price table. */
  readonly costMicros?: number | null;
  readonly priceVersion?: string | null;
  readonly cached?: boolean;
}

const OPERATION_NAME: Record<GenAiOperation, string> = {
  chat: 'chat',
  stream: 'chat',
  structured: 'chat',
};

function providerOf(model: string): string {
  return model.startsWith('gemini') ? 'gcp.gemini' : 'openai_compatible';
}

/** Attributes known before the call starts. */
export function genAiRequestAttributes(info: GenAiSpanInfo): Attributes {
  return {
    'gen_ai.operation.name': OPERATION_NAME[info.operation],
    'gen_ai.provider.name': providerOf(info.requestModel),
    'gen_ai.request.model': info.requestModel,
    'recsy.llm.call': info.operation,
    'recsy.llm.task_class': info.taskClass,
    'recsy.llm.tier': info.tier,
  };
}

/** Attributes known when the call ends. Absent values are left off rather than set to zero. */
export function genAiResultAttributes(result: GenAiResultInfo): Attributes {
  const out: Attributes = {
    'gen_ai.response.model': result.responseModel,
    'gen_ai.usage.input_tokens': result.inputTokens,
    'gen_ai.usage.output_tokens': result.outputTokens,
  };
  if (result.ttftMs != null) out['recsy.llm.ttft_ms'] = Math.round(result.ttftMs);
  if (result.costMicros != null) {
    out['recsy.llm.cost_micros'] = result.costMicros;
    if (result.priceVersion) out['recsy.llm.price_version'] = result.priceVersion;
  }
  if (result.cached != null) out['recsy.llm.cached'] = result.cached;
  return out;
}

export interface GenAiSpanHandle {
  /** Writes the result attributes. */
  readonly finish: (result: GenAiResultInfo) => void;
  /** Marks the span as failed. Does not end it. */
  readonly fail: (err: unknown) => void;
  readonly end: () => void;
}

/** Starts a client span for one model call. For streams, where a callback does not fit; the caller must `end()`. */
export function startGenAiSpan(
  info: GenAiSpanInfo,
  tracer: Tracer = trace.getTracer('recsy.llm'),
): GenAiSpanHandle {
  const span = tracer.startSpan(`${OPERATION_NAME[info.operation]} ${info.requestModel}`, {
    attributes: genAiRequestAttributes(info),
  });
  return {
    finish: (result) => span.setAttributes(genAiResultAttributes(result)),
    fail: (err) => {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err instanceof Error ? err.name : 'error',
      });
      span.setAttribute('error.type', err instanceof Error ? err.name : 'unknown');
    },
    end: () => span.end(),
  };
}

/** Runs `fn` inside a client span: an error marks it failed, and it always ends. Errors are rethrown. */
export async function withGenAiSpan<T>(
  info: GenAiSpanInfo,
  fn: (finish: (result: GenAiResultInfo) => void) => Promise<T>,
  tracer: Tracer = trace.getTracer('recsy.llm'),
): Promise<T> {
  const handle = startGenAiSpan(info, tracer);
  try {
    return await fn(handle.finish);
  } catch (err) {
    handle.fail(err);
    throw err;
  } finally {
    handle.end();
  }
}
