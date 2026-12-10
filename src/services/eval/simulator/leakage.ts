/**
 * Leakage classifier for simulated user messages.
 *
 * Contents: `detectLeakage`, `LeakFlag`, `FEATURE_PATTERNS`, `normalizeName`.
 *
 * Notes: Plan 35 WP-15, after Zhu et al. (arXiv 2403.16416): a dialogue is discarded when the simulator names a
 * phone or states a spec that is not in its card, because then the system is being fed the answer by the
 * simulator rather than discovering the need. Three leak kinds discard the dialogue: a catalog phone name,
 * a brand the card does not allow, and a spec number with a unit (or a chipset name) that is not in the card.
 * A fourth kind, an early reveal of a card fact before its scheduled turn, is reported but does not discard.
 * This is a rule-based check with a name list from the catalog, so a paraphrased spec or a misspelled model can
 * slip through; the dialogues stored in the private store allow a manual spot check.
 *
 * Used by: `src/services/eval/simulator/dialogue.ts`, `scripts/eval-simulator.ts`.
 */
import { budgetAtTurn, type PersonaCard } from './persona-card';

export type LeakKind = 'phone-name' | 'brand' | 'spec' | 'early-reveal';

export interface LeakFlag {
  readonly kind: LeakKind;
  /** Short, non-sensitive detail (a matched term), for the manual spot check. */
  readonly detail: string;
}

export const DISCARDING_KINDS: readonly LeakKind[] = ['phone-name', 'brand', 'spec'];

/** Lowercase letters and digits only, with single spaces. */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export const FEATURE_PATTERNS: Readonly<Record<string, RegExp>> = {
  nfc: /\bnfc\b|contactless/i,
  wireless_charging: /wireless\s+charg/i,
  headphone_jack: /headphone\s+jack|3\.5\s*mm|aux\s+port/i,
  microsd_slot: /micro\s?sd|card\s+slot|expandable/i,
  network_5g: /\b5g\b/i,
  water_resistance: /water|waterproof|\bip\s?6\d\b/i,
  esim: /\be-?sim\b/i,
  telephoto_camera: /telephoto|optical\s+zoom|periscope/i,
  high_refresh_rate: /refresh\s+rate|\b(?:90|120|144)\s?hz\b|smooth\s+scroll/i,
};

const SPEC_NUMBER = /\b\d+(?:\.\d+)?\s?(?:mah|mp|megapixels?|hz|gb|tb|nits|mm|w|watts?)\b/gi;
const CHIPSET =
  /\b(?:snapdragon|dimensity|exynos|tensor|bionic|helio|kirin|a1[5-9]\s?pro|a1[5-9])\b/gi;

function termsMentioned(msg: string, names: readonly string[]): string[] {
  const text = ` ${normalizeName(msg)} `;
  const hits: string[] = [];
  for (const n of names) {
    const norm = normalizeName(n);
    if (norm.length < 4) continue;
    if (text.includes(` ${norm} `)) hits.push(norm);
  }
  return hits;
}

export interface LeakageInput {
  readonly message: string;
  readonly card: PersonaCard;
  readonly turn: number;
  /** Catalog phone names, for example `Pixel 9 Pro` or `Galaxy S24`. */
  readonly phoneNames: readonly string[];
  /** Catalog brands, for example `Samsung`. */
  readonly brands: readonly string[];
}

/** Brand words a card with this platform may use. */
function allowedBrandWords(card: PersonaCard): Set<string> {
  const ios = card.slots.some((s) => s.kind === 'platform' && s.value === 'ios');
  return new Set(ios ? ['apple', 'iphone', 'ios'] : []);
}

export function detectLeakage(input: LeakageInput): LeakFlag[] {
  const { message, card, turn } = input;
  const flags: LeakFlag[] = [];
  const allowed = allowedBrandWords(input.card);

  for (const n of termsMentioned(message, input.phoneNames)) {
    // A model name that is only an allowed platform word (for example "iphone") is not a leak by itself.
    if (allowed.has(n)) continue;
    flags.push({ kind: 'phone-name', detail: n });
  }
  for (const b of termsMentioned(message, input.brands)) {
    if (allowed.has(b)) continue;
    flags.push({ kind: 'brand', detail: b });
  }
  const spec = [...message.matchAll(SPEC_NUMBER), ...message.matchAll(CHIPSET)];
  for (const m of spec) flags.push({ kind: 'spec', detail: m[0].toLowerCase() });

  // Early reveal: a fact whose turn has not come yet.
  const future = card.slots.filter((s) => s.revealTurn > turn);
  for (const s of future) {
    if (s.kind === 'feature') {
      const p = FEATURE_PATTERNS[String(s.value)];
      if (p?.test(message)) flags.push({ kind: 'early-reveal', detail: `feature:${s.value}` });
    } else if (s.kind === 'platform') {
      const re = s.value === 'ios' ? /\b(?:iphone|ios|apple)\b/i : /\bandroid\b/i;
      if (re.test(message)) flags.push({ kind: 'early-reveal', detail: `platform:${s.value}` });
    } else if (s.kind === 'priority') {
      if (new RegExp(`\\b${String(s.value)}\\b`, 'i').test(message))
        flags.push({ kind: 'early-reveal', detail: `priority:${s.value}` });
    }
  }
  // Dollar amounts: a budget before it is stated, or a price that is not on the card (a catalog price) leaks.
  const dollars = [...message.matchAll(/\$\s?(\d[\d,]*)/g)].map((m) =>
    Number(m[1]!.replace(/,/g, '')),
  );
  const budgetSlot = card.slots.find((s) => s.kind === 'budget');
  if (budgetSlot && dollars.length > 0) {
    const held = budgetAtTurn(card, turn);
    const known = new Set<number>([Number(budgetSlot.value)]);
    if (card.mutation && turn >= card.mutation.atTurn) known.add(card.mutation.newBudget);
    for (const d of dollars) {
      if (turn < budgetSlot.revealTurn) flags.push({ kind: 'early-reveal', detail: 'budget' });
      else if (!known.has(d) && d !== held)
        flags.push({ kind: 'spec', detail: 'price-not-in-card' });
    }
  }
  return flags;
}

export function isDiscarding(flags: readonly LeakFlag[]): boolean {
  return flags.some((f) => DISCARDING_KINDS.includes(f.kind));
}
