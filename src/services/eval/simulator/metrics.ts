/**
 * Multi-turn simulator metrics: slot capture, slot retention, mutation responsiveness, turns to an acceptable pick.
 *
 * Contents: `slotPresent`, `scoreDialogue`, `summarizeDialogues`, types `DialogueTurn`, `DialogueScore`.
 *
 * Notes: Plan 35 WP-15. Operates on the requirements state the production extractor returned after each turn.
 * Capture is whether a slot said at turn t is in the state after turn t. Retention is whether every slot said
 * at an earlier turn is still there after a later turn (the forgetting check). Mutation responsiveness is whether
 * the state holds the new budget right after the user changes it. Turns to acceptable pick is the first turn whose
 * picks all satisfy the persona's final constraints (as judged by the injected `acceptable` check), or null.
 * Slot matching reuses the terms of the extraction eval (`FEATURE_TERMS`), so a differently worded must-have is a
 * miss: the metric is strict on purpose and says so. Dialogues the leakage classifier discarded are excluded
 * and counted separately. These are simulator results, not user results.
 *
 * Used by: `scripts/eval-simulator.ts`.
 */
import type { AspectName } from '@/lib/constants';
import { FEATURE_TERMS } from '@/services/eval/recommender/ranker-eval';
import type { UserRequirements } from '@/services/recommender/requirements-schema';

import { wilsonInterval } from '../run-record';
import { budgetAtTurn, type CardSlot, type PersonaCard } from './persona-card';

export interface DialogueTurn {
  readonly turn: number;
  /** Requirements state after this turn, or null if the turn errored. */
  readonly state: UserRequirements | null;
  readonly pickSlugs: readonly string[];
  /** Whether the picks are acceptable under the persona's final constraints. */
  readonly acceptable: boolean;
}

const within1pct = (want: number, got: number | undefined) =>
  got !== undefined && Math.abs(got - want) <= want * 0.01;

/** Is this card slot held in the state? `budget` compares against `heldBudget` (after any change). */
export function slotPresent(
  slot: CardSlot,
  state: UserRequirements,
  ctx: { heldBudget: number | null; priorityCount: number },
): boolean {
  switch (slot.kind) {
    case 'budget':
      return ctx.heldBudget !== null && within1pct(ctx.heldBudget, state.budget_usd?.max);
    case 'priority': {
      const top = [...state.priorities]
        .sort((a, b) => b.weight - a.weight)
        .slice(0, Math.max(1, ctx.priorityCount))
        .map((p) => p.aspect as AspectName);
      return top.includes(slot.value as AspectName);
    }
    case 'feature': {
      const term = (FEATURE_TERMS[String(slot.value)] ?? String(slot.value)).toLowerCase();
      return [...state.must_haves, ...state.deal_breakers].join(' | ').toLowerCase().includes(term);
    }
    case 'platform': {
      const text = [...state.must_haves, ...state.brand_preference.liked].join(' | ').toLowerCase();
      return slot.value === 'ios' ? /iphone|\bios\b|apple/.test(text) : /android/.test(text);
    }
  }
}

export interface DialogueScore {
  readonly captureChecked: number;
  readonly captureOk: number;
  readonly retentionChecked: number;
  readonly retentionOk: number;
  /** null when the card has no budget change. */
  readonly mutationResponsive: boolean | null;
  readonly turnsToAcceptable: number | null;
  readonly turns: number;
}

export function scoreDialogue(card: PersonaCard, turns: readonly DialogueTurn[]): DialogueScore {
  let captureChecked = 0;
  let captureOk = 0;
  let retentionChecked = 0;
  let retentionOk = 0;
  let mutationResponsive: boolean | null = null;
  let turnsToAcceptable: number | null = null;
  for (const t of turns) {
    if (turnsToAcceptable === null && t.acceptable && t.pickSlugs.length > 0)
      turnsToAcceptable = t.turn;
    if (!t.state) continue;
    const revealedBy = card.slots.filter((s) => s.revealTurn <= t.turn);
    const priorityCount = revealedBy.filter((s) => s.kind === 'priority').length;
    const ctx = { heldBudget: budgetAtTurn(card, t.turn), priorityCount };
    for (const s of revealedBy) {
      const ok = slotPresent(s, t.state, ctx);
      if (s.revealTurn === t.turn) {
        captureChecked += 1;
        if (ok) captureOk += 1;
      } else {
        retentionChecked += 1;
        if (ok) retentionOk += 1;
      }
    }
    if (card.mutation && t.turn === card.mutation.atTurn)
      mutationResponsive = within1pct(card.mutation.newBudget, t.state.budget_usd?.max);
  }
  return {
    captureChecked,
    captureOk,
    retentionChecked,
    retentionOk,
    mutationResponsive,
    turnsToAcceptable,
    turns: turns.length,
  };
}

export interface Rate {
  readonly value: number | null;
  readonly ci95: [number, number] | null;
  readonly num: number;
  readonly den: number;
}

const rate = (num: number, den: number): Rate => ({
  value: den > 0 ? num / den : null,
  ci95: den > 0 ? wilsonInterval(num, den) : null,
  num,
  den,
});

export interface SimulatorSummary {
  readonly dialogues: number;
  readonly discarded: number;
  readonly discardRate: Rate;
  readonly earlyRevealDialogues: number;
  readonly capture: Rate;
  readonly retention: Rate;
  readonly mutation: Rate;
  readonly acceptableWithinMax: Rate;
  /** Median turns to acceptable pick among dialogues that reached one; null if none did. */
  readonly medianTurnsToAcceptable: number | null;
}

export function summarizeDialogues(
  items: readonly {
    readonly discarded: boolean;
    readonly earlyReveal: boolean;
    readonly score: DialogueScore | null;
  }[],
): SimulatorSummary {
  const kept = items.filter((i) => !i.discarded && i.score);
  const sum = (f: (s: DialogueScore) => number) => kept.reduce((a, i) => a + f(i.score!), 0);
  const mut = kept.filter((i) => i.score!.mutationResponsive !== null);
  const reached = kept
    .map((i) => i.score!.turnsToAcceptable)
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  const median = reached.length
    ? reached.length % 2
      ? reached[(reached.length - 1) / 2]!
      : (reached[reached.length / 2 - 1]! + reached[reached.length / 2]!) / 2
    : null;
  return {
    dialogues: items.length,
    discarded: items.filter((i) => i.discarded).length,
    discardRate: rate(items.filter((i) => i.discarded).length, items.length),
    earlyRevealDialogues: items.filter((i) => i.earlyReveal).length,
    capture: rate(
      sum((s) => s.captureOk),
      sum((s) => s.captureChecked),
    ),
    retention: rate(
      sum((s) => s.retentionOk),
      sum((s) => s.retentionChecked),
    ),
    mutation: rate(mut.filter((i) => i.score!.mutationResponsive).length, mut.length),
    acceptableWithinMax: rate(reached.length, kept.length),
    medianTurnsToAcceptable: median,
  };
}
