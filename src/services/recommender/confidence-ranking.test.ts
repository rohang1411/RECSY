import { describe, expect, it } from 'vitest';
import { weightedAspectScore } from './match';
import type { AspectName } from '@/lib/constants';

describe('Confidence-weighted aspect scoring', () => {
  const weights = new Map<AspectName, number>([
    ['camera', 0.3],
    ['battery', 0.3],
    ['performance', 0.2],
    ['display', 0.1],
    ['value', 0.1],
  ]);

  it('calibrates scores using source-confidence sentiment aggregation', () => {
    // Phone A: High raw score (9.5) but extremely low confidence (0.1, single unverified review)
    // Phone B: Solid raw score (8.8) with very high confidence (0.95, 15+ verified reviews)
    const aspectScoresA = new Map<AspectName, number>([
      ['camera', 9.5],
      ['battery', 9.5],
      ['performance', 9.0],
    ]);
    const aspectConfidencesA = new Map<AspectName, number>([
      ['camera', 0.1],
      ['battery', 0.1],
      ['performance', 0.1],
    ]);

    const aspectScoresB = new Map<AspectName, number>([
      ['camera', 8.8],
      ['battery', 8.8],
      ['performance', 8.5],
    ]);
    const aspectConfidencesB = new Map<AspectName, number>([
      ['camera', 0.95],
      ['battery', 0.95],
      ['performance', 0.95],
    ]);

    // Unweighted scores: Phone A outscores Phone B due to noisy unverified claims
    const unweightedA = weightedAspectScore(aspectScoresA, weights);
    const unweightedB = weightedAspectScore(aspectScoresB, weights);
    expect(unweightedA).toBeGreaterThan(unweightedB);

    // Confidence-weighted scores: Bayesian shrinkage pulls Phone A towards neutral baseline (5.0),
    // properly promoting Phone B's verified multi-source consensus
    const weightedA = weightedAspectScore(aspectScoresA, weights, aspectConfidencesA);
    const weightedB = weightedAspectScore(aspectScoresB, weights, aspectConfidencesB);
    expect(weightedB).toBeGreaterThan(weightedA);
  });
});
