/** <!-- not-a-metric:file --> Column names and fixture values only; no measurement is stated here.
 * Tests for the model-call performance table (Plan 35 WP-31).
 *
 * Contents: missing values are labelled, not zero; an empty window says so.
 * Used by: vitest.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LlmPerformance } from './llm-performance';

const row = {
  area: 'Phone Q&A',
  feature: 'Grounded answer',
  calls: 4,
  latencyP50Ms: null,
  latencyP95Ms: null,
  ttftSamples: 0,
  ttftP50Ms: null,
  ttftP95Ms: null,
  meanInputTokens: 900,
  meanOutputTokens: 120,
  pricedCalls: 0,
  unpricedCalls: 4,
  meanCostMicros: null,
  totalCostMicros: 0,
};

describe('LlmPerformance', () => {
  it('shows missing latency, first token and price as missing', () => {
    const html = renderToStaticMarkup(<LlmPerformance rows={[row]} events={4} days={7} />);
    expect(html).toContain('not recorded');
    expect(html).toContain('not priced');
    expect(html).not.toContain('0 ms');
    expect(html).toContain('0/4');
  });

  it('says so when the window is empty', () => {
    const html = renderToStaticMarkup(<LlmPerformance rows={[]} events={0} days={7} />);
    expect(html).toContain('No calls recorded in this window.');
  });
});
