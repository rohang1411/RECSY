/**
 * Task classes, tier mapping and model pools for the LLM gateway.
 *
 * Purpose: decide which models serve a request. The task class comes from the call site (`taskClass`), never from
 * words in a log label: renaming a label cannot change which model answers (Plan 35 WP-30, finding F-L2).
 * Contents: `resolveTaskClass`, `DEFAULT_TASK_CLASS`, `taskClassToBaseTier`, `DEFAULT_TIER_MODEL_POOLS`,
 *   `tierModelPool`, `isPreviewModel`.
 * Notes: `LLM_BALANCED_MODEL` and `LLM_REASONING_MODEL` replace the Gemini model id in the pools, and
 *   `LLM_ALLOW_PREVIEW_MODELS=false` removes preview models. Changing a pool or the task-to-tier mapping changes
 *   answers: rerun the answer eval (WP-12) and record it before merging (Plan 35 WP-16 route-table rule).
 * Used by: ./router.ts.
 */
import { env } from '@/env';
import type { ExecutionTier, LlmUsageContext, TaskClass } from '../types';

export interface ModelCandidate {
  readonly providerId:
    | 'gemini'
    | 'groq'
    | 'nvidia'
    | 'cerebras'
    | 'openai'
    | 'github'
    | 'openrouter';
  readonly model: string;
  readonly maxTokens: number;
  readonly contextWindow: number;
  /** For a Gemini candidate: the env variable whose value replaces `model` (LLM_BALANCED_MODEL, LLM_REASONING_MODEL). */
  readonly modelEnv?: 'LLM_BALANCED_MODEL' | 'LLM_REASONING_MODEL';
}

/** Used when a caller declares nothing. Matches what undeclared calls were routed as before WP-30 in practice. */
export const DEFAULT_TASK_CLASS: TaskClass = 'GROUNDED_SYNTHESIS';

/**
 * The task class a call declared: the explicit argument, else `usageContext.taskClass`, else the default.
 * There is no inference from `area`, `feature` or `source`; those fields are labels for usage logs only.
 */
export function resolveTaskClass(
  explicitClass?: TaskClass,
  context?: Partial<LlmUsageContext>,
): TaskClass {
  return explicitClass ?? context?.taskClass ?? DEFAULT_TASK_CLASS;
}

/**
 * Maps task classes to their base execution tier.
 */
export function taskClassToBaseTier(taskClass: TaskClass): ExecutionTier {
  switch (taskClass) {
    case 'EXTRACTION':
      return 'fast';
    case 'DISAMBIGUATION':
    case 'GROUNDED_SYNTHESIS':
      return 'balanced';
    case 'DEEP_REASONING':
      return 'reasoning';
    case 'EMBEDDING':
      return 'fast';
    default:
      return 'balanced';
  }
}

/**
 * Model candidate pools ordered by preference for each execution tier.
 */
export const DEFAULT_TIER_MODEL_POOLS: Record<ExecutionTier, readonly ModelCandidate[]> = {
  fast: [
    {
      providerId: 'groq',
      model: 'llama-3.1-8b-instant',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
    {
      providerId: 'cerebras',
      model: 'llama3.1-8b',
      maxTokens: 4096,
      contextWindow: 8_192,
    },
    {
      providerId: 'openai',
      model: 'gpt-4o-mini',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
    {
      providerId: 'gemini',
      modelEnv: 'LLM_BALANCED_MODEL',
      model: 'gemini-3-flash-preview',
      maxTokens: 8192,
      contextWindow: 1_000_000,
    },
  ],
  balanced: [
    {
      providerId: 'gemini',
      modelEnv: 'LLM_BALANCED_MODEL',
      model: 'gemini-3-flash-preview',
      maxTokens: 8192,
      contextWindow: 1_000_000,
    },
    {
      providerId: 'groq',
      model: 'llama-3.3-70b-versatile',
      maxTokens: 8192,
      contextWindow: 128_000,
    },
    {
      providerId: 'nvidia',
      model: 'meta/llama-3.3-70b-instruct',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
    {
      providerId: 'github',
      model: 'gpt-4o-mini',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
    {
      providerId: 'openai',
      model: 'gpt-4o-mini',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
  ],
  reasoning: [
    {
      providerId: 'gemini',
      modelEnv: 'LLM_REASONING_MODEL',
      model: 'gemini-2.5-pro',
      maxTokens: 8192,
      contextWindow: 1_000_000,
    },
    {
      providerId: 'openai',
      model: 'gpt-4o',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
    {
      providerId: 'nvidia',
      model: 'deepseek-ai/deepseek-r1',
      maxTokens: 8192,
      contextWindow: 64_000,
    },
    {
      providerId: 'groq',
      model: 'llama-3.3-70b-versatile',
      maxTokens: 8192,
      contextWindow: 128_000,
    },
    {
      providerId: 'github',
      model: 'Meta-Llama-3.1-70B-Instruct',
      maxTokens: 4096,
      contextWindow: 128_000,
    },
    {
      providerId: 'gemini',
      modelEnv: 'LLM_BALANCED_MODEL',
      model: 'gemini-3-flash-preview',
      maxTokens: 8192,
      contextWindow: 1_000_000,
    },
  ],
};

/** Preview and experimental ids can change or be withdrawn without a new id (Plan 35 F-L3). */
export function isPreviewModel(model: string): boolean {
  return /preview|(^|[-_])exp(erimental)?($|[-_])/i.test(model);
}

export interface PoolConfig {
  readonly balancedModel: string;
  readonly reasoningModel: string;
  readonly allowPreview: boolean;
}

function poolConfigFromEnv(): PoolConfig {
  return {
    balancedModel: env.LLM_BALANCED_MODEL,
    reasoningModel: env.LLM_REASONING_MODEL,
    allowPreview: env.LLM_ALLOW_PREVIEW_MODELS,
  };
}

const poolCache = new Map<string, readonly ModelCandidate[]>();

/**
 * The candidates for a tier, in preference order, with the configured Gemini ids applied and previews removed when
 * `LLM_ALLOW_PREVIEW_MODELS` is false. Memoised per configuration, so the router stays allocation-free.
 */
export function tierModelPool(
  tier: ExecutionTier,
  config: PoolConfig = poolConfigFromEnv(),
): readonly ModelCandidate[] {
  const key = `${tier}|${config.balancedModel}|${config.reasoningModel}|${config.allowPreview}`;
  const hit = poolCache.get(key);
  if (hit) return hit;
  const pool = DEFAULT_TIER_MODEL_POOLS[tier]
    .map((c) => {
      if (!c.modelEnv) return c;
      const model =
        c.modelEnv === 'LLM_BALANCED_MODEL' ? config.balancedModel : config.reasoningModel;
      return { ...c, model };
    })
    .filter((c) => config.allowPreview || !isPreviewModel(c.model));
  poolCache.set(key, pool);
  return pool;
}
