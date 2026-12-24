import { describe, expect, it } from 'vitest';

import {
  extractQuantities,
  findUnsupportedQuantities,
  quantityMatches,
} from './numeric-quantities';

describe('extractQuantities', () => {
  it('reads thousands separators as one number', () => {
    const [q] = extractQuantities('a 5,000 mAh battery');
    expect(q).toMatchObject({ unit: 'mah', values: [5000] });
  });

  it('reads the same value with and without separator or space', () => {
    const a = extractQuantities('5,000 mAh')[0]!;
    const b = extractQuantities('5000mAh')[0]!;
    expect(a.values).toEqual(b.values);
    expect(a.unit).toBe(b.unit);
  });

  it('normalizes units', () => {
    expect(extractQuantities('2.5 kg')[0]).toMatchObject({ unit: 'g', values: [2500] });
    expect(extractQuantities('3.2 GHz')[0]).toMatchObject({ unit: 'hz', values: [3.2e9] });
    expect(extractQuantities('1 TB')[0]).toMatchObject({ unit: 'gb', values: [1000, 1024] });
    expect(extractQuantities('6.7"')[0]).toMatchObject({ unit: 'in', values: [6.7] });
    expect(extractQuantities('6.7 inches')[0]).toMatchObject({ unit: 'in', values: [6.7] });
    expect(extractQuantities('$1,299.99')[0]).toMatchObject({ unit: 'usd', values: [1299.99] });
    expect(extractQuantities('45%')[0]).toMatchObject({ unit: 'pct', values: [45] });
  });

  it('does not read digits glued to words (model names) as quantities', () => {
    expect(extractQuantities('the Galaxy S24 and Pixel A15')).toEqual([]);
  });

  it('does not treat the word "in" as inches', () => {
    expect(extractQuantities('lasts 8 hours in tests')[0]).toMatchObject({ unit: 'hour' });
    expect(extractQuantities('up to 6 in the box')[0]).toMatchObject({ unit: 'none' });
  });
});

describe('quantityMatches', () => {
  const q = (t: string) => extractQuantities(t)[0]!;

  it('matches equal values in the same unit', () => {
    expect(quantityMatches(q('65W'), q('65 W'))).toBe(true);
  });

  it('rejects the same value in a different unit', () => {
    expect(quantityMatches(q('65 W'), q('65 Hz'))).toBe(false);
  });

  it('lets a unitless number match any unit with the same value', () => {
    expect(quantityMatches(q('5000'), q('5000 mAh'))).toBe(true);
  });

  it('accepts TB as 1000 or 1024 GB', () => {
    expect(quantityMatches(q('1 TB'), q('1024 GB'))).toBe(true);
    expect(quantityMatches(q('1 TB'), q('1000 GB'))).toBe(true);
    expect(quantityMatches(q('1 TB'), q('512 GB'))).toBe(false);
  });
});

describe('findUnsupportedQuantities regression cases (Plan 35 N-08)', () => {
  it('rejects "99" against a source that only contains "999" (substring false pass)', () => {
    expect(
      findUnsupportedQuantities('The price is 99 dollars.', 'It costs 999 dollars.'),
    ).toHaveLength(1);
    expect(
      findUnsupportedQuantities('It has 99 nits', 'Peak brightness reaches 999 nits'),
    ).toHaveLength(1);
  });

  it('accepts "5,000 mAh" against "5000mAh" and the reverse (separator false flag)', () => {
    expect(findUnsupportedQuantities('It has a 5,000 mAh battery.', 'Battery: 5000mAh')).toEqual(
      [],
    );
    expect(findUnsupportedQuantities('It has a 5000mAh battery.', 'Battery: 5,000 mAh')).toEqual(
      [],
    );
  });

  it('rejects "5,000" against "5000000" and "50"', () => {
    expect(findUnsupportedQuantities('5,000 mAh', '5000000 mAh')).toHaveLength(1);
    expect(findUnsupportedQuantities('5,000 mAh', '50 mAh')).toHaveLength(1);
  });

  it('reports only the numbers that are unsupported', () => {
    const bad = findUnsupportedQuantities(
      '5000 mAh and 200W charging',
      'battery 5000 mAh, 65W charging',
    );
    expect(bad.map((b) => b.raw)).toEqual(['200W']);
  });
});

describe('dimensions written with "x"', () => {
  it('does not read a dimension separator as a zoom factor', () => {
    expect(
      findUnsupportedQuantities('147.0 x 70.6 x 7.6mm', 'It measures 147 by 70.6 by 7.6mm.'),
    ).toEqual([]);
  });

  it('still reads a zoom factor', () => {
    expect(findUnsupportedQuantities('10x zoom', '5x optical zoom').map((q) => q.unit)).toEqual([
      'x',
    ]);
  });
});
