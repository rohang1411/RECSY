/**
 * Persona cards and reveal schedules for the multi-turn user simulator.
 *
 * Contents: `PersonaCard`, `cardFromGold`, `factsAtTurn`, `budgetAtTurn`, `buildSimulatorPrompt`, `featureLabel`.
 *
 * Notes: Plan 35 WP-15. A card holds only what the simulated user knows about themselves: a budget, up to two
 * priorities, hard features and a platform, each with the turn it is first said. It never holds a target phone,
 * a catalog row or a spec, so the simulator cannot copy one into a message (leakage control after Zhu et al.,
 * arXiv 2403.16416; the second control is the classifier in `leakage.ts`). A budget change at a later turn tests
 * whether the system follows an edit. Cards are built from the recommendation gold, with a seeded schedule.
 * Results from this simulator are simulator results, not user results.
 *
 * Used by: `src/services/eval/simulator/{dialogue,leakage,metrics}.ts`, `scripts/eval-simulator.ts`.
 */
import type { AspectName } from '@/lib/constants';
import type { RecommendationGold } from '@/services/eval/gold/task-gold';
import { seededRandom } from '@/services/eval/gold/agreement';

export type SlotKind = 'budget' | 'priority' | 'feature' | 'platform';

export interface CardSlot {
  readonly kind: SlotKind;
  /** Budget in USD, an aspect, a feature name from `hard-features.ts`, or `ios` / `android`. */
  readonly value: string | number;
  /** First turn (1-based) at which the user states it. */
  readonly revealTurn: number;
}

export interface PersonaCard {
  readonly id: string;
  readonly slots: readonly CardSlot[];
  /** The budget changes to `newBudget` at `atTurn`, replacing the first one. */
  readonly mutation: { readonly atTurn: number; readonly newBudget: number } | null;
  readonly maxTurns: number;
}

const FEATURE_LABELS: Readonly<Record<string, string>> = {
  nfc: 'NFC for contactless payments',
  wireless_charging: 'wireless charging',
  headphone_jack: 'a headphone jack',
  microsd_slot: 'a microSD card slot',
  network_5g: '5G',
  water_resistance: 'water resistance',
  esim: 'eSIM support',
  telephoto_camera: 'a telephoto camera',
  high_refresh_rate: 'a high refresh rate screen',
};

export function featureLabel(feature: string): string {
  return FEATURE_LABELS[feature] ?? feature.replace(/_/g, ' ');
}

/**
 * Build a card from recommendation gold. Turn 1 states the budget and the first priority; later turns add the
 * other priority, each hard feature and the platform in a seeded order. With `withMutation` the budget moves by
 * about a quarter, up or down, at the last scheduled turn.
 */
export function cardFromGold(
  gold: RecommendationGold,
  seed: number,
  opts: { withMutation?: boolean } = {},
): PersonaCard {
  const rand = seededRandom(seed);
  const slots: CardSlot[] = [];
  if (gold.budget_max_usd !== undefined)
    slots.push({ kind: 'budget', value: gold.budget_max_usd, revealTurn: 1 });
  const [first, ...restPriorities] = gold.priorities;
  if (first) slots.push({ kind: 'priority', value: first, revealTurn: 1 });
  const later: Omit<CardSlot, 'revealTurn'>[] = [
    ...restPriorities.map((v) => ({ kind: 'priority' as const, value: v })),
    ...gold.hard_features.map((v) => ({ kind: 'feature' as const, value: v })),
    ...(gold.platform ? [{ kind: 'platform' as const, value: gold.platform }] : []),
  ];
  // Seeded shuffle, then spread over turns 2..4 (at most two new slots per turn).
  for (let i = later.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [later[i], later[j]] = [later[j]!, later[i]!];
  }
  later.forEach((s, i) => slots.push({ ...s, revealTurn: 2 + Math.floor(i / 2) }));
  const lastReveal = Math.max(1, ...slots.map((s) => s.revealTurn));
  let mutation: PersonaCard['mutation'] = null;
  if (opts.withMutation && gold.budget_max_usd !== undefined) {
    const up = rand() < 0.5;
    const raw = gold.budget_max_usd * (up ? 1.25 : 0.75);
    mutation = { atTurn: lastReveal + 1, newBudget: Math.max(50, Math.round(raw / 50) * 50) };
  }
  return {
    id: gold.id,
    slots,
    mutation,
    maxTurns: mutation?.atTurn ?? lastReveal,
  };
}

/** The budget the user holds at a turn, after any change. */
export function budgetAtTurn(card: PersonaCard, turn: number): number | null {
  const b = card.slots.find((s) => s.kind === 'budget');
  if (!b) return null;
  if (card.mutation && turn >= card.mutation.atTurn) return card.mutation.newBudget;
  return Number(b.value);
}

/** Slots first stated at exactly this turn. */
export function factsAtTurn(card: PersonaCard, turn: number): CardSlot[] {
  return card.slots.filter((s) => s.revealTurn === turn);
}

function describe(slot: CardSlot): string {
  switch (slot.kind) {
    case 'budget':
      return `your maximum budget is $${slot.value}`;
    case 'priority':
      return `${slot.value as AspectName} matters a lot to you`;
    case 'feature':
      return `you must have ${featureLabel(String(slot.value))}`;
    case 'platform':
      return slot.value === 'ios'
        ? 'you want an iPhone (you are staying on iOS)'
        : 'you want an Android phone';
  }
}

export const SIMULATOR_SYSTEM = `You play a person looking for a new phone, chatting with a phone recommendation assistant.
Write only the next message from this person, in one or two short casual sentences, with no quotation marks.
Say only the facts you are told to say in this turn, in your own words. Do not add other needs or numbers.
Never name a phone model, a brand, a chipset or a technical specification number (mAh, MP, Hz, GB, W, nits), even if the assistant did.
If the assistant suggested a phone, you may react in general terms (too expensive, not what I need) without naming it.`;

/**
 * The prompt for one simulator turn. It contains the facts this turn reveals and the topics already covered,
 * and no catalog or assistant output beyond a one-line, name-free summary the caller chooses to pass.
 */
export function buildSimulatorPrompt(
  card: PersonaCard,
  turn: number,
  opts: { assistantNote?: string } = {},
): { system: string; user: string } {
  const lines: string[] = [];
  const mutation = card.mutation && turn === card.mutation.atTurn ? card.mutation : null;
  const now = factsAtTurn(card, turn);
  if (turn === 1) lines.push('This is the first message of the chat.');
  else
    lines.push(`This is message ${turn} of the chat. You already told the assistant some needs.`);
  if (now.length > 0) {
    lines.push('Say these new facts this turn:');
    for (const s of now) lines.push(`- ${describe(s)}`);
  }
  if (mutation) {
    lines.push(
      `Say that your budget has changed and is now $${mutation.newBudget} (it replaces your earlier budget).`,
    );
  }
  if (now.length === 0 && !mutation)
    lines.push('Say you are happy to hear more options; add no new needs.');
  if (opts.assistantNote)
    lines.push(`Assistant's last reply, summarised without names: ${opts.assistantNote}`);
  return { system: SIMULATOR_SYSTEM, user: lines.join('\n') };
}
