import { GeminiProvider } from '../gemini';
import { listCostMicros, PRICE_TABLE_VERSION } from '@/services/metering/pricing';
import { startGenAiSpan, type GenAiResultInfo } from '../genai-telemetry';
import { recordLlmUsageEvent } from '../usage';
import type {
  ChatDelta,
  ChatInput,
  ChatResult,
  EmbedOptions,
  EmbedResult,
  LlmProvider,
  LlmUsageContext,
  StructuredInput,
  StructuredResult,
} from '../types';
import { CircuitBreakerRegistry } from './circuit-breaker';
import { getKeyPool } from '../keys/key-pool';
import { getQuotaGovernor, initQuotaGovernorFromKeyPool } from './quota-governor';
import { ModelRouter } from './router';
import { CascadeExecutor } from './cascade-executor';

/** Cost and price version for a finished call; the cost is null when the model is not in the price table. */
function costFields(
  model: string,
  tokensIn: number,
  tokensOut: number,
): { costMicros: number | null; priceVersion: string | null } {
  const costMicros = listCostMicros(model, tokensIn, tokensOut);
  return { costMicros, priceVersion: costMicros === null ? null : PRICE_TABLE_VERSION };
}

export class ModelGatewayProvider implements LlmProvider {
  readonly name = 'model-gateway-router';
  private readonly geminiProvider: GeminiProvider;
  private readonly keyPool = getKeyPool();
  private readonly circuitBreakers = new CircuitBreakerRegistry();
  private readonly quotaGovernor = getQuotaGovernor();
  private readonly router: ModelRouter;
  private readonly executor: CascadeExecutor;

  constructor() {
    initQuotaGovernorFromKeyPool(this.quotaGovernor, this.keyPool);
    this.geminiProvider = new GeminiProvider({ recordUsage: false });
    this.router = new ModelRouter(this.keyPool, this.circuitBreakers, this.quotaGovernor);
    this.executor = new CascadeExecutor(
      this.geminiProvider,
      this.keyPool,
      this.circuitBreakers,
      this.quotaGovernor,
    );
  }

  async chat(input: ChatInput): Promise<ChatResult> {
    const startedAt = performance.now();
    const resolution = this.router.resolveExecutionChain({
      explicitTaskClass: input.taskClass,
      explicitTier: input.preferredTier,
      messages: input.messages,
      usageContext: input.usageContext,
    });
    const span = startGenAiSpan({
      operation: 'chat',
      requestModel: resolution.candidates[0]?.model ?? input.model,
      taskClass: resolution.taskClass,
      tier: resolution.targetTier,
    });

    try {
      const result = await this.executor.executeChat(
        input,
        resolution.candidates,
        input.usageContext?.userByokKey,
        input.usageContext?.userByokProvider,
      );

      const latencyMs = performance.now() - startedAt;
      const cost = costFields(result.model, result.usage.tokensIn, result.usage.tokensOut);
      span.finish({
        responseModel: result.model,
        inputTokens: result.usage.tokensIn,
        outputTokens: result.usage.tokensOut,
        cached: result.cached,
        ...cost,
      });

      await recordLlmUsageEvent({
        provider: result.model.startsWith('gemini') ? 'gemini' : 'openai-compatible',
        model: result.model,
        operation: 'chat',
        usageContext: {
          ...input.usageContext,
          area: input.usageContext?.area ?? 'gateway',
          metadata: {
            ...input.usageContext?.metadata,
            taskClass: resolution.taskClass,
            tier: resolution.targetTier,
            ...cost,
          },
        },
        inputTokens: result.usage.tokensIn,
        outputTokens: result.usage.tokensOut,
        latencyMs,
      });

      return result;
    } catch (err) {
      span.fail(err);
      throw err;
    } finally {
      span.end();
    }
  }

  async *chatStream(input: ChatInput): AsyncIterable<ChatDelta> {
    const startedAt = performance.now();
    const resolution = this.router.resolveExecutionChain({
      explicitTaskClass: input.taskClass,
      explicitTier: input.preferredTier,
      messages: input.messages,
      usageContext: input.usageContext,
    });
    const span = startGenAiSpan({
      operation: 'stream',
      requestModel: resolution.candidates[0]?.model ?? input.model,
      taskClass: resolution.taskClass,
      tier: resolution.targetTier,
    });

    let tokensIn = 0;
    let tokensOut = 0;
    let usedModel = input.model;
    let streamError: unknown = null;
    /** Milliseconds from the start of the call to the first piece of text (Plan 35 WP-31). */
    let ttftMs: number | null = null;

    try {
      for await (const delta of this.executor.executeStream(
        input,
        resolution.candidates,
        input.usageContext?.userByokKey,
        input.usageContext?.userByokProvider,
      )) {
        if (delta.model) {
          usedModel = delta.model;
        }
        if (ttftMs === null && delta.textDelta) {
          ttftMs = performance.now() - startedAt;
        }
        if (delta.usage) {
          tokensIn = delta.usage.tokensIn;
          tokensOut = delta.usage.tokensOut;
        }
        yield delta;
      }
    } catch (err) {
      streamError = err;
      span.fail(err);
      throw err;
    } finally {
      const latencyMs = performance.now() - startedAt;
      const cost = costFields(usedModel, tokensIn, tokensOut);
      const result: GenAiResultInfo = {
        responseModel: usedModel,
        inputTokens: tokensIn,
        outputTokens: tokensOut,
        ttftMs,
        ...cost,
      };
      span.finish(result);
      span.end();
      await recordLlmUsageEvent({
        provider: usedModel.startsWith('gemini') ? 'gemini' : 'openai-compatible',
        model: usedModel,
        operation: 'stream',
        usageContext: {
          ...input.usageContext,
          area: input.usageContext?.area ?? 'gateway',
          metadata: {
            ...input.usageContext?.metadata,
            taskClass: resolution.taskClass,
            tier: resolution.targetTier,
            ...(ttftMs !== null ? { ttftMs: Math.round(ttftMs) } : {}),
            ...cost,
            ...(streamError ? { error: true } : {}),
          },
        },
        inputTokens: tokensIn,
        outputTokens: tokensOut,
        latencyMs,
        errorCode: streamError instanceof Error ? streamError.name : undefined,
      });
    }
  }

  async structured<T>(input: StructuredInput<T>): Promise<StructuredResult<T>> {
    const startedAt = performance.now();
    const resolution = this.router.resolveExecutionChain({
      explicitTaskClass: input.taskClass,
      explicitTier: input.preferredTier,
      messages: input.messages,
      usageContext: input.usageContext,
    });
    const span = startGenAiSpan({
      operation: 'structured',
      requestModel: resolution.candidates[0]?.model ?? input.model,
      taskClass: resolution.taskClass,
      tier: resolution.targetTier,
    });

    try {
      const result = await this.executor.executeStructured<T>(
        input,
        resolution.candidates,
        input.usageContext?.userByokKey,
        input.usageContext?.userByokProvider,
      );

      const latencyMs = performance.now() - startedAt;
      const cost = costFields(result.model, result.usage.tokensIn, result.usage.tokensOut);
      span.finish({
        responseModel: result.model,
        inputTokens: result.usage.tokensIn,
        outputTokens: result.usage.tokensOut,
        cached: result.cached,
        ...cost,
      });

      await recordLlmUsageEvent({
        provider: result.model.startsWith('gemini') ? 'gemini' : 'openai-compatible',
        model: result.model,
        operation: 'structured',
        usageContext: {
          ...input.usageContext,
          area: input.usageContext?.area ?? 'gateway',
          metadata: {
            ...input.usageContext?.metadata,
            taskClass: resolution.taskClass,
            tier: resolution.targetTier,
            attempts: result.attempts,
            ...cost,
          },
        },
        inputTokens: result.usage.tokensIn,
        outputTokens: result.usage.tokensOut,
        latencyMs,
      });

      return result;
    } catch (err) {
      span.fail(err);
      throw err;
    } finally {
      span.end();
    }
  }

  async embed(
    texts: readonly string[],
    model?: string,
    usageContext?: LlmUsageContext,
    options?: EmbedOptions,
  ): Promise<EmbedResult> {
    return this.executor.executeEmbed(texts, model, usageContext, options);
  }
}
