/**
 * Unit-normalizing number parser (Plan 35 WP-23 step 2, shared with the WP-12 answer harness).
 *
 * Why: the numeric check used to compare number strings. It accepted "99" against "999"
 * (substring) and rejected "5,000 mAh" against "5000mAh" (it split the number at the comma).
 * This module parses numbers and units into values and compares values, never substrings.
 *
 * Scope: smartphone spec language (mAh, W, Hz, nits, inches, mm, g, GB/TB/MB, MP, x, %, years,
 * hours, currency). A number with no recognized unit is a plain number and matches any source
 * number of the same value. Values match within {@link RELATIVE_TOLERANCE}.
 */

export type QuantityUnit =
  | 'mah'
  | 'w'
  | 'hz'
  | 'nits'
  | 'in'
  | 'mm'
  | 'g'
  | 'gb'
  | 'mb'
  | 'mp'
  | 'x'
  | 'k'
  | 'pct'
  | 'year'
  | 'hour'
  | 'usd'
  | 'eur'
  | 'gbp'
  | 'inr'
  | 'jpy'
  | 'none';

export interface Quantity {
  /** The text as written, for messages. */
  readonly raw: string;
  readonly unit: QuantityUnit;
  /** Normalized values. More than one only when a unit is ambiguous (1 TB is 1000 or 1024 GB). */
  readonly values: readonly number[];
}

/** Two values match when they differ by at most this fraction of the larger one. */
export const RELATIVE_TOLERANCE = 0.005;

interface UnitSpec {
  readonly unit: QuantityUnit;
  /** Multipliers applied to the written value to reach the canonical unit. */
  readonly factors: readonly number[];
}

const UNIT_TABLE: Readonly<Record<string, UnitSpec>> = {
  mah: { unit: 'mah', factors: [1] },
  w: { unit: 'w', factors: [1] },
  hz: { unit: 'hz', factors: [1] },
  khz: { unit: 'hz', factors: [1e3] },
  mhz: { unit: 'hz', factors: [1e6] },
  ghz: { unit: 'hz', factors: [1e9] },
  nit: { unit: 'nits', factors: [1] },
  nits: { unit: 'nits', factors: [1] },
  inch: { unit: 'in', factors: [1] },
  inches: { unit: 'in', factors: [1] },
  '"': { unit: 'in', factors: [1] },
  mm: { unit: 'mm', factors: [1] },
  cm: { unit: 'mm', factors: [10] },
  g: { unit: 'g', factors: [1] },
  kg: { unit: 'g', factors: [1000] },
  gb: { unit: 'gb', factors: [1] },
  tb: { unit: 'gb', factors: [1000, 1024] },
  mb: { unit: 'mb', factors: [1] },
  mp: { unit: 'mp', factors: [1] },
  x: { unit: 'x', factors: [1] },
  k: { unit: 'k', factors: [1] },
  '%': { unit: 'pct', factors: [1] },
  year: { unit: 'year', factors: [1] },
  years: { unit: 'year', factors: [1] },
  yr: { unit: 'year', factors: [1] },
  yrs: { unit: 'year', factors: [1] },
  hour: { unit: 'hour', factors: [1] },
  hours: { unit: 'hour', factors: [1] },
  hr: { unit: 'hour', factors: [1] },
  hrs: { unit: 'hour', factors: [1] },
  h: { unit: 'hour', factors: [1] },
  usd: { unit: 'usd', factors: [1] },
  dollar: { unit: 'usd', factors: [1] },
  dollars: { unit: 'usd', factors: [1] },
  eur: { unit: 'eur', factors: [1] },
  gbp: { unit: 'gbp', factors: [1] },
  inr: { unit: 'inr', factors: [1] },
  jpy: { unit: 'jpy', factors: [1] },
};

const CURRENCY_SYMBOL: Readonly<Record<string, QuantityUnit>> = {
  $: 'usd',
  '€': 'eur',
  '£': 'gbp',
  '₹': 'inr',
  '¥': 'jpy',
};

const NUMBER_RE = new RegExp(
  [
    // "x" before another number is a dimension separator (147.0 x 70.6 mm), not a zoom factor
    // not glued to a word, so "S24" and "A15" are not read as 24 and 15
    '(?<![\\w.])',
    '(?:(?<cur>[$€£₹¥])\\s?)?',
    // 1,29,999 (Indian grouping) | 1,299.99 | 5,000 | 5000 | 6.7
    '(?<num>\\d{1,2}(?:,\\d{2})+,\\d{3}(?:\\.\\d+)?|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)',
    '(?:\\s?(?<unit>mah|khz|mhz|ghz|hz|nits?|inch(?:es)?|mm|cm|kg|gb|tb|mb|mp|w|g|k|x(?!\\s*\\d)|years?|yrs?|hours?|hrs?|h|usd|eur|gbp|inr|jpy|dollars?)(?![a-z0-9])|\\s?(?<sym>["%]))?',
  ].join(''),
  'giu',
);

/** Extracts every number in `text` with its unit, normalized. */
export function extractQuantities(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const groups = m.groups ?? {};
    const written = Number((groups.num ?? '').replace(/,/g, ''));
    if (!Number.isFinite(written)) continue;

    const unitText = (groups.unit ?? groups.sym ?? '').toLowerCase();
    let spec: UnitSpec | undefined = unitText ? UNIT_TABLE[unitText] : undefined;
    if (!spec && groups.cur) {
      const unit = CURRENCY_SYMBOL[groups.cur];
      if (unit) spec = { unit, factors: [1] };
    }
    out.push({
      raw: m[0].trim(),
      unit: spec?.unit ?? 'none',
      values: (spec?.factors ?? [1]).map((f) => written * f),
    });
  }
  return out;
}

function close(a: number, b: number): boolean {
  if (a === b) return true;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= scale * RELATIVE_TOLERANCE;
}

/**
 * True when `claimed` is supported by `source`: same value within tolerance, and the same unit
 * unless either side has no unit.
 */
export function quantityMatches(claimed: Quantity, source: Quantity): boolean {
  if (claimed.unit !== 'none' && source.unit !== 'none' && claimed.unit !== source.unit) {
    return false;
  }
  return claimed.values.some((c) => source.values.some((s) => close(c, s)));
}

/** Quantities in `answer` that no quantity in `premise` supports. */
export function findUnsupportedQuantities(answer: string, premise: string): Quantity[] {
  const sourceQuantities = extractQuantities(premise);
  return extractQuantities(answer).filter(
    (claimed) => !sourceQuantities.some((s) => quantityMatches(claimed, s)),
  );
}
