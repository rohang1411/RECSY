/**
 * Numeric claims in review text that contradict the catalog spec (Plan 35 WP-27).
 *
 * Contents: `findSpecConflicts`, `extractClaims`, `TOLERANCE`, types `SpecClaim`, `SpecConflict`.
 *
 * Notes: pure. A claim is a number with a unit and a nearby keyword (battery mAh, wired or wireless charging
 * watts, refresh rate, screen size, weight, RAM, peak brightness). It conflicts when it differs from the catalog
 * value by more than the tolerance for its kind. Claims are skipped when their sentence is about something else:
 * a comparison ("vs", "compared to", "than the", "previous", "last year"), another variant (a word such as Pro,
 * Plus, Ultra, Max, Mini, FE, Fold or Flip that the phone's own model name does not contain), or a refresh rate
 * below the catalog's maximum (adaptive displays run slower modes). The catalog can itself be wrong, so a conflict
 * marks a chunk for review or quarantine, not a verified error. The false-positive rate is not measured; run
 * `pnpm sources:audit conflicts` (dry run) and read what it flags before `--apply`.
 *
 * Used by: `scripts/sources-audit.ts`, `src/services/chat/source-disagreements.ts`.
 */
import type { PhoneSpec } from '@/features/phones/schema';

export type ClaimKey =
  | 'battery_mah'
  | 'wired_w'
  | 'wireless_w'
  | 'refresh_hz'
  | 'screen_in'
  | 'weight_g'
  | 'ram_gb'
  | 'peak_nits';

export interface SpecClaim {
  readonly key: ClaimKey;
  readonly value: number;
  readonly sentence: string;
}

export interface SpecConflict extends SpecClaim {
  readonly specValue: number;
}

/** Relative tolerance by kind; refresh rate and RAM are compared exactly in their own rules. */
export const TOLERANCE: Readonly<Record<ClaimKey, number>> = {
  battery_mah: 0.05,
  wired_w: 0.1,
  wireless_w: 0.1,
  refresh_hz: 0.1,
  screen_in: 0.03,
  weight_g: 0.05,
  ram_gb: 0,
  peak_nits: 0.25,
};

const COMPARISON =
  /\b(?:vs\.?|versus|compared\s+(?:to|with)|than\s+the|previous|predecessor|last\s+(?:year|gen|generation)|successor|upgrade\s+from|older)\b/i;
const VARIANT_WORDS = [
  'xl',
  'pro',
  'plus',
  'ultra',
  'max',
  'mini',
  'fe',
  'fold',
  'flip',
  'lite',
  'se',
];

const num = (s: string) => Number.parseFloat(s.replace(/,/g, ''));

export function extractClaims(text: string): SpecClaim[] {
  const out: SpecClaim[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const push = (key: ClaimKey, raw: string | undefined) => {
      if (raw === undefined) return;
      const value = num(raw);
      if (Number.isFinite(value)) out.push({ key, value, sentence });
    };
    for (const m of sentence.matchAll(/(\d[\d,]{2,5})\s*mah\b/gi)) push('battery_mah', m[1]);
    const watt = /(\d{2,3}(?:\.\d)?)\s*-?\s*w(?:att)?s?\b/gi;
    for (const m of sentence.matchAll(watt)) {
      const after = sentence.slice(m.index! + m[0].length, m.index! + m[0].length + 25);
      const before = sentence.slice(Math.max(0, m.index! - 25), m.index!);
      // The word right after the number decides first ("27W wired and 21W wireless"), then the wider context.
      const adjacent = after.slice(0, 12);
      const context = `${before} ${after}`;
      if (/wireless|qi\b|magsafe/i.test(adjacent)) push('wireless_w', m[1]);
      else if (/wired/i.test(adjacent)) push('wired_w', m[1]);
      else if (/wireless|qi\b|magsafe/i.test(context)) push('wireless_w', m[1]);
      else if (/wired|charg|charger|fast/i.test(context)) push('wired_w', m[1]);
    }
    for (const m of sentence.matchAll(/(\d{2,3})\s*-?\s*hz\b/gi)) {
      const v = num(m[1]!);
      if (v >= 30 && v <= 240 && /display|screen|refresh|panel|amoled|oled|lcd/i.test(sentence))
        push('refresh_hz', m[1]);
    }
    for (const m of sentence.matchAll(/(\d(?:\.\d{1,2})?)\s*-?\s*(?:inch(?:es)?|in\b|")/gi)) {
      const v = num(m[1]!);
      if (v >= 3.5 && v <= 8.5 && /display|screen|panel|diagonal/i.test(sentence))
        push('screen_in', m[1]);
    }
    for (const m of sentence.matchAll(/(\d{2,3}(?:\.\d)?)\s*(?:g|grams)\b/gi))
      if (/weigh|weight|heavy|light/i.test(sentence)) push('weight_g', m[1]);
    for (const m of sentence.matchAll(/(\d{1,2})\s*gb\s*(?:of\s*)?(?:ram|memory)\b/gi))
      push('ram_gb', m[1]);
    for (const m of sentence.matchAll(/(?<!\d)(?<!\d[.,])(\d{1,2},\d{3}|\d{3,4})\s*nits\b/gi))
      if (/peak|max|brightness/i.test(sentence)) push('peak_nits', m[1]);
  }
  return out;
}

function specValue(spec: PhoneSpec, key: ClaimKey): number | null {
  switch (key) {
    case 'battery_mah':
      return spec.battery_mah ?? null;
    case 'wired_w':
      return spec.charging?.wired_w ?? null;
    case 'wireless_w':
      return spec.charging?.wireless_w ?? null;
    case 'refresh_hz':
      return spec.display?.refresh_rate_hz ?? null;
    case 'screen_in':
      return spec.display?.size_in ?? null;
    case 'weight_g':
      return spec.weight_g ?? null;
    case 'ram_gb':
      return spec.ram_gb ?? null;
    case 'peak_nits':
      return spec.display?.peak_brightness_nits ?? null;
  }
}

/** Variant words in a sentence that the phone's own model name does not contain. */
function foreignVariant(sentence: string, modelTokens: ReadonlySet<string>): boolean {
  const words = sentence.toLowerCase().match(/[a-z]+/g) ?? [];
  return words.some((w) => VARIANT_WORDS.includes(w) && !modelTokens.has(w));
}

/** Claims in `text` that are about this phone: comparisons and other variants are left out. */
export function claimsAboutThisPhone(text: string, model: string): SpecClaim[] {
  const modelTokens = new Set(model.toLowerCase().match(/[a-z]+/g) ?? []);
  return extractClaims(text).filter(
    (claim) => !COMPARISON.test(claim.sentence) && !foreignVariant(claim.sentence, modelTokens),
  );
}

export function findSpecConflicts(text: string, model: string, spec: PhoneSpec): SpecConflict[] {
  const out: SpecConflict[] = [];
  for (const claim of claimsAboutThisPhone(text, model)) {
    const truth = specValue(spec, claim.key);
    // A catalog value of 0 for wattage can be an unrecorded value (see hard-features.ts), so it cannot refute a claim.
    if (truth === null || (truth === 0 && claim.key.endsWith('_w'))) continue;
    const tol = TOLERANCE[claim.key];
    let conflict: boolean;
    if (claim.key === 'refresh_hz') conflict = claim.value > truth * (1 + tol);
    else if (claim.key === 'ram_gb') conflict = claim.value !== truth;
    else conflict = Math.abs(claim.value - truth) / truth > tol;
    if (conflict) out.push({ ...claim, specValue: truth });
  }
  return out;
}
