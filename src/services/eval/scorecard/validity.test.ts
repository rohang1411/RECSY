/**
 * Tests for scorecard validity statistics on synthetic snapshots.
 *
 * Contents: spearman, priceSegment, testRetest, interModel, anchorAgreement, confidenceCalibration, decision rule.
 *
 * Notes: Plan 35 WP-14. Values are small hand-built tables whose answers are worked out in the comments.
 *
 * Used by: `pnpm vitest run src/services/eval/scorecard`.
 */
import { describe, expect, it } from 'vitest';

import {
  anchorAgreement,
  confidenceCalibration,
  decideBradleyTerry,
  interModel,
  priceSegment,
  spearman,
  testRetest,
  type ScoreObs,
  type Snapshot,
} from './validity';

const snap = (
  label: string,
  scores: Record<string, number>,
  aspect = 'battery',
  conf = 0.8,
): Snapshot => ({
  label,
  rows: Object.entries(scores).map(
    ([slug, score]): ScoreObs => ({ slug, aspect, score, confidence: conf, segment: 'mid' }),
  ),
});

describe('spearman', () => {
  it('is 1 for a monotone relation and -1 for a reversed one', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 35, 90])).toBeCloseTo(1, 10);
    expect(spearman([1, 2, 3, 4], [9, 7, 5, 1])).toBeCloseTo(-1, 10);
  });
  it('uses average ranks for ties', () => {
    // x ranks 1,2.5,2.5,4 ; y ranks 1,2,3,4 -> rho = 0.9486832981
    expect(spearman([1, 2, 2, 3], [1, 2, 3, 4])).toBeCloseTo(0.9486832981, 8);
  });
  it('is null with fewer than 3 points or no variance', () => {
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNull();
  });
});

describe('priceSegment', () => {
  it('bands USD prices and handles missing prices', () => {
    expect(priceSegment(199)).toBe('under-300');
    expect(priceSegment(300)).toBe('300-600');
    expect(priceSegment(999.99)).toBe('600-1000');
    expect(priceSegment(1000)).toBe('1000-plus');
    expect(priceSegment(null)).toBe('unknown');
    expect(priceSegment(0)).toBe('unknown');
  });
});

describe('testRetest', () => {
  it('needs two snapshots', () => {
    expect(() => testRetest([snap('a', { x: 5 })])).toThrow();
  });

  it('reports zero noise and zero flips for identical runs', () => {
    const r = testRetest([snap('a', { x: 5, y: 6, z: 7 }), snap('b', { x: 5, y: 6, z: 7 })]);
    expect(r.meanSd).toBe(0);
    expect(r.pairsCompared).toBe(3);
    expect(r.pairsFlipped).toBe(0);
    expect(r.flipRate).toBe(0);
  });

  it('counts a swapped pair as a flip', () => {
    // pairs: x-y flips (x<y then x>y), x-z stable, y-z: run a 6<7, run b 6<7? y=6,z=7 -> stable
    const r = testRetest([snap('a', { x: 5, y: 6, z: 7 }), snap('b', { x: 6.5, y: 6, z: 7 })]);
    expect(r.pairsCompared).toBe(3);
    expect(r.pairsFlipped).toBe(1);
    expect(r.flipRate).toBeCloseTo(1 / 3, 10);
    // SD of x over [5, 6.5] is 1.06066; y and z are 0 -> mean 0.35355
    expect(r.meanSd).toBeCloseTo(1.06066017 / 3, 6);
    expect(r.maxSd).toBeCloseTo(1.06066017, 6);
  });

  it('ignores pairs that are tied and keeps segments apart', () => {
    const a: Snapshot = {
      label: 'a',
      rows: [
        { slug: 'p', aspect: 'camera', score: 5, confidence: 0.5, segment: 's1' },
        { slug: 'q', aspect: 'camera', score: 5, confidence: 0.5, segment: 's1' },
        { slug: 'r', aspect: 'camera', score: 9, confidence: 0.5, segment: 's2' },
      ],
    };
    const b: Snapshot = { ...a, label: 'b' };
    const r = testRetest([a, b]);
    expect(r.pairsCompared).toBe(0);
    expect(r.flipRate).toBeNull();
  });
});

describe('interModel', () => {
  it('computes rho per aspect over shared cells', () => {
    const a = [snap('a1', { x: 1, y: 2, z: 3, w: 4 })];
    const b = [snap('b1', { x: 10, y: 20, z: 30, w: 25 })];
    const r = interModel(a, b);
    expect(r.pairs).toBe(4);
    // ranks a: 1,2,3,4 ; b: 1,2,4,3 -> rho = 0.8
    expect(r.overallRho).toBeCloseTo(0.8, 10);
    expect(r.rhoByAspect.battery).toBeCloseTo(0.8, 10);
  });
});

describe('anchorAgreement', () => {
  it('passes when the score follows the objective value and fails when it does not', () => {
    const s = [snap('a', { a: 3, b: 5, c: 7, d: 9 })];
    const good = new Map([
      ['a', 3000],
      ['b', 4000],
      ['c', 5000],
      ['d', 6000],
    ]);
    const bad = new Map([
      ['a', 6000],
      ['b', 5000],
      ['c', 4000],
      ['d', 3000],
    ]);
    const r = anchorAgreement(s, [
      { def: { name: 'capacity', aspect: 'battery' }, values: good },
      { def: { name: 'capacity-reversed', aspect: 'battery' }, values: bad },
      { def: { name: 'brightness', aspect: 'display' }, values: good },
    ]);
    expect(r[0]).toMatchObject({ phones: 4, passes: true });
    expect(r[0]!.rho).toBeCloseTo(1, 10);
    expect(r[1]!.passes).toBe(false);
    expect(r[2]).toMatchObject({ phones: 0, rho: null, passes: null });
  });
});

describe('confidenceCalibration', () => {
  it('is positive when confident cells vary less across runs', () => {
    const mk = (label: string, vals: [number, number][]): Snapshot => ({
      label,
      rows: vals.map(([score, conf], i) => ({
        slug: `p${i}`,
        aspect: 'camera',
        score,
        confidence: conf,
        segment: 's',
      })),
    });
    // conf 0.9 cells stay put; conf 0.3 cells move by 2
    const r = confidenceCalibration([
      mk('a', [
        [5, 0.9],
        [6, 0.9],
        [4, 0.3],
        [5, 0.3],
        [7, 0.6],
        [3, 0.6],
      ]),
      mk('b', [
        [5, 0.9],
        [6, 0.9],
        [6, 0.3],
        [7, 0.3],
        [7, 0.6],
        [4, 0.6],
      ]),
      mk('c', [
        [5, 0.9],
        [6, 0.9],
        [4, 0.3],
        [5, 0.3],
        [7, 0.6],
        [3, 0.6],
      ]),
    ]);
    expect(r.cells).toBe(6);
    expect(r.rho!).toBeGreaterThan(0.5);
    expect(r.madByTercile[0]!).toBeGreaterThan(r.madByTercile[2]!);
  });
});

describe('decideBradleyTerry', () => {
  it('triggers on flips above 20% or an anchor below 0.5', () => {
    expect(decideBradleyTerry({ flipRate: 0.21, anchors: [] }).triggerWp25).toBe(true);
    expect(decideBradleyTerry({ flipRate: 0.2, anchors: [] }).triggerWp25).toBe(false);
    const d = decideBradleyTerry({
      flipRate: 0.05,
      anchors: [{ name: 'capacity', aspect: 'battery', phones: 20, rho: 0.3, passes: false }],
    });
    expect(d.triggerWp25).toBe(true);
    expect(d.reasons[0]).toContain('capacity');
  });
  it('says insufficient when nothing could be measured', () => {
    expect(decideBradleyTerry({ flipRate: null, anchors: [] })).toMatchObject({
      triggerWp25: false,
      insufficient: true,
    });
  });
});
