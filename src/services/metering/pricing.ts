/**
 * Static model pricing map in micro-USD per 1M tokens.
 * Normative reference: Section 7.9 of plan 25.
 *
 * 1 USD = 1,000,000 micro-USD.
 * e.g. $0.15 per 1M input tokens = 150,000 micro-USD.
 */

/**
 * Version of the price table below. Bump it whenever a price changes, so a stored cost can be tied to the table that
 * produced it (Plan 35 WP-31). These are list prices for a paid plan: on the free tier the real bill is zero, and the
 * figure is only a comparison. The values were set in Plan 25 and were not re-checked against provider pages in WP-31.
 */
export const PRICE_TABLE_VERSION = 'plan25-v2';

export interface ModelPricing {
  readonly inPerMTok: number; // micro-USD per 1M input tokens
  readonly outPerMTok: number; // micro-USD per 1M output tokens
}

export const MODEL_PRICING_MAP: Record<string, ModelPricing> = {
  // Groq gpt-oss list prices, read from console.groq.com/docs/models on 2026-12-23.
  'openai/gpt-oss-20b': { inPerMTok: 170_000, outPerMTok: 360_000 },
  'openai/gpt-oss-120b': { inPerMTok: 330_000, outPerMTok: 710_000 },

  // Qwen4 35B list price from the model's maker, as listed on appndo.com on 2026-12-23. NVIDIA NIM, which
  // serves it here, publishes no per-token price.
  'qwen/qwen4-35b-a3b': { inPerMTok: 60_000, outPerMTok: 360_000 },

  // Fast tier
  'llama-3.1-8b-instant': { inPerMTok: 50_000, outPerMTok: 80_000 },
  'llama3.1-8b': { inPerMTok: 100_000, outPerMTok: 100_000 },
  'gpt-4o-mini': { inPerMTok: 150_000, outPerMTok: 600_000 },
  'gemini-3-flash-preview': { inPerMTok: 75_000, outPerMTok: 300_000 },
  'gemini-2.5-flash': { inPerMTok: 75_000, outPerMTok: 300_000 },

  // Balanced tier
  'llama-3.3-70b-versatile': { inPerMTok: 590_000, outPerMTok: 790_000 },
  'meta/llama-3.3-70b-instruct': { inPerMTok: 700_000, outPerMTok: 900_000 },

  // Reasoning tier
  'gemini-2.5-pro': { inPerMTok: 1_250_000, outPerMTok: 5_000_000 },
  'gpt-4o': { inPerMTok: 2_500_000, outPerMTok: 10_000_000 },
  'deepseek-ai/deepseek-r1': { inPerMTok: 550_000, outPerMTok: 2_190_000 },
  'Meta-Llama-3.1-70B-Instruct': { inPerMTok: 700_000, outPerMTok: 900_000 },

  // Embedding models
  'gemini-embedding-001': { inPerMTok: 20_000, outPerMTok: 0 },
  'text-embedding-004': { inPerMTok: 20_000, outPerMTok: 0 },
};

const DEFAULT_PRICING: ModelPricing = { inPerMTok: 75_000, outPerMTok: 300_000 };

/**
 * Calculates estimated query cost in micro-USD.
 */
export function estimateQueryCostMicros(
  model?: string | null,
  tokensIn?: number | null,
  tokensOut?: number | null,
): number {
  const tin = Math.max(tokensIn ?? 0, 0);
  const tout = Math.max(tokensOut ?? 0, 0);
  if (tin === 0 && tout === 0) return 0;

  const pricing = (model && MODEL_PRICING_MAP[model]) || DEFAULT_PRICING;
  const inCost = (tin * pricing.inPerMTok) / 1_000_000;
  const outCost = (tout * pricing.outPerMTok) / 1_000_000;

  return Math.round(inCost + outCost);
}

/**
 * List-price equivalent in micro-USD, or null when the model is not in the price table. Unlike
 * `estimateQueryCostMicros` it never falls back to a default price, so an unpriced model shows up as "not priced"
 * in cost summaries instead of as a made-up number.
 */
export function listCostMicros(
  model: string | null | undefined,
  tokensIn: number | null | undefined,
  tokensOut: number | null | undefined,
): number | null {
  if (!model || !MODEL_PRICING_MAP[model]) return null;
  return estimateQueryCostMicros(model, tokensIn, tokensOut);
}
