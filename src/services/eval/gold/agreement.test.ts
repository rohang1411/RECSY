/**
 * Tests for label agreement statistics.
 *
 * Contents: hand-computed kappa values, undefined cases, binary collapse, bootstrap interval properties.
 *
 * Notes: the expected values below were worked out by hand from the kappa definition (see comments), not copied
 * from the function's output.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { describe, expect, it } from 'vitest';

import {
  binaryKappa,
  bootstrapKappa,
  exactAgreement,
  seededRandom,
  weightedKappa,
  type Pair,
} from './agreement';

const pairs = (a: number[], b: number[]): Pair[] => a.map((x, i) => ({ a: x, b: b[i]! }));

describe('weightedKappa', () => {
  it('is 1 for identical labels that use more than one grade', () => {
    expect(weightedKappa(pairs([0, 1, 2, 3], [0, 1, 2, 3]))).toBeCloseTo(1, 12);
  });
  it('matches the hand-worked quadratic value', () => {
    // a = 0,1,2,3 and b = 0,1,2,2. Observed weighted disagreement = (1/4) * (1/9) = 1/36.
    // Expected = (1/9) * (1/4) * (0.25*14 + 0.25*6 + 0.5*6 + 0*14) = 2/9. Kappa = 1 - (1/36)/(2/9) = 0.875.
    expect(weightedKappa(pairs([0, 1, 2, 3], [0, 1, 2, 2]))).toBeCloseTo(0.875, 12);
  });
  it('matches the hand-worked linear value', () => {
    // Same data, linear weights |i-j|/3. Observed = (1/4)(1/3) = 1/12.
    // Expected = (1/3)(1/4)(0.25*6 + 0.25*4 + 0.5*4 + 0*6) = (1/12)(4.5) = 0.375. Kappa = 1 - (1/12)/0.375 = 7/9.
    expect(weightedKappa(pairs([0, 1, 2, 3], [0, 1, 2, 2]), { weights: 'linear' })).toBeCloseTo(
      7 / 9,
      12,
    );
  });
  it('is negative when raters systematically disagree', () => {
    expect(weightedKappa(pairs([0, 3, 0, 3], [3, 0, 3, 0]))!).toBeLessThan(0);
  });
  it('is undefined (null) when both raters use one grade throughout', () => {
    expect(weightedKappa(pairs([2, 2, 2], [2, 2, 2]))).toBeNull();
  });
  it('rejects labels outside the scale and empty input', () => {
    expect(() => weightedKappa(pairs([4], [0]))).toThrow();
    expect(() => weightedKappa([])).toThrow();
  });
});

describe('exactAgreement and binaryKappa', () => {
  it('counts equal pairs', () => {
    expect(exactAgreement(pairs([0, 1, 2, 3], [0, 1, 2, 2]))).toBe(0.75);
  });
  it('collapses grades 2 and 3 to relevant', () => {
    // 2 vs 3 now agree; 0,1 vs 0,1 agree: perfect binary agreement with both classes present.
    expect(binaryKappa(pairs([0, 1, 2, 3], [0, 1, 3, 2]))).toBeCloseTo(1, 12);
  });
});

describe('bootstrapKappa', () => {
  const data = pairs(
    [0, 0, 1, 1, 2, 2, 3, 3, 0, 1, 2, 3, 2, 1, 3, 0],
    [0, 1, 1, 1, 2, 3, 3, 3, 0, 0, 2, 3, 1, 1, 2, 0],
  );
  it('returns an interval that contains the value and is repeatable for one seed', () => {
    const r1 = bootstrapKappa(data, { seed: 7, resamples: 500 })!;
    const r2 = bootstrapKappa(data, { seed: 7, resamples: 500 })!;
    expect(r1).toEqual(r2);
    expect(r1.ci95[0]).toBeLessThanOrEqual(r1.value);
    expect(r1.ci95[1]).toBeGreaterThanOrEqual(r1.value);
    expect(r1.ci95[1]).toBeLessThanOrEqual(1);
  });
  it('seededRandom stays in [0, 1)', () => {
    const r = seededRandom(3);
    for (let i = 0; i < 1000; i += 1) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
