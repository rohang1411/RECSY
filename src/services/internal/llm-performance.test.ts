/**
 * Tests for the LLM performance summary (Plan 35 WP-31).
 *
 * Contents: percentiles, missing values counted as missing, unpriced calls, cache hits excluded.
 * Used by: vitest.
 */
import { describe, expect, it } from 'vitest';
import { percentile, summarizeLlmPerformance, type LlmEventSample } from './llm-performance';

function sample(over: Partial<LlmEventSample> = {}): LlmEventSample {
  return {
    area: 'Phone Q&A',
    feature: 'Grounded answer',
    model: 'm',
    inputTokens: 100,
    outputTokens: 20,
    latencyMs: 1000,
    cached: false,
    metadata: {},
    ...over,
  };
}

describe('percentile', () => {
  it('uses nearest rank and returns null for no data', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
    expect(percentile([7], 0.95)).toBe(7);
  });
});

describe('summarizeLlmPerformance', () => {
  it('summarises latency, first-token time and cost per feature', () => {
    const rows = summarizeLlmPerformance([
      sample({ latencyMs: 1000, metadata: { ttftMs: 300, costMicros: 10 } }),
      sample({ latencyMs: 2000, metadata: { ttftMs: 500, costMicros: 30 } }),
      sample({ latencyMs: 3000, metadata: { ttftMs: 700, costMicros: 20 } }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      calls: 3,
      latencyP50Ms: 2000,
      ttftSamples: 3,
      ttftP50Ms: 500,
      pricedCalls: 3,
      meanCostMicros: 20,
      totalCostMicros: 60,
    });
  });

  it('counts missing latency, first-token time and price as missing, not zero', () => {
    const [row] = summarizeLlmPerformance([
      sample({ latencyMs: null, metadata: {} }),
      sample({ latencyMs: 400, metadata: { costMicros: null } }),
    ]);
    expect(row).toMatchObject({
      calls: 2,
      latencyP50Ms: 400,
      ttftSamples: 0,
      ttftP50Ms: null,
      pricedCalls: 0,
      unpricedCalls: 2,
      meanCostMicros: null,
      totalCostMicros: 0,
    });
  });

  it('leaves cache hits out and keeps features apart', () => {
    const rows = summarizeLlmPerformance([
      sample({ cached: true }),
      sample({ feature: 'Answer support check' }),
      sample({ feature: 'Answer support check' }),
      sample(),
    ]);
    expect(rows.map((r) => [r.feature, r.calls])).toEqual([
      ['Answer support check', 2],
      ['Grounded answer', 1],
    ]);
  });
});
