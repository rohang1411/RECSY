/**
 * Dialogue driver: one simulated user against the recommender, with leakage control.
 *
 * Contents: `runDialogue`, types `DialogueRecord`, `SimulateFn`, `RespondFn`.
 *
 * Notes: Plan 35 WP-15. The driver is pure orchestration over two injected functions, so it is tested with fakes
 * and the script plugs in a Groq user simulator and the production extractor plus ranker. It builds the
 * simulator prompt from the card only (never the catalog), passes at most a name-free summary of the last
 * pick count, runs the leakage classifier on every simulated message, and stops early on a discarding leak
 * (the dialogue is kept for the record but flagged). An erroring turn ends the dialogue.
 *
 * Used by: `scripts/eval-simulator.ts`.
 */
import type { UserRequirements } from '@/services/recommender/requirements-schema';

import { detectLeakage, isDiscarding, type LeakFlag } from './leakage';
import { scoreDialogue, type DialogueScore, type DialogueTurn } from './metrics';
import { buildSimulatorPrompt, type PersonaCard } from './persona-card';

export type SimulateFn = (prompt: { system: string; user: string }) => Promise<string>;

export interface RespondResult {
  readonly requirements: UserRequirements;
  readonly pickSlugs: readonly string[];
  /** Whether the picks satisfy the persona's final constraints. */
  readonly acceptable: boolean;
}

export type RespondFn = (
  message: string,
  previous: UserRequirements | null,
  turn: number,
) => Promise<RespondResult>;

export interface DialogueRecord {
  readonly cardId: string;
  readonly turns: readonly (DialogueTurn & {
    readonly message: string;
    readonly flags: readonly LeakFlag[];
  })[];
  readonly discarded: boolean;
  readonly earlyReveal: boolean;
  readonly error: string | null;
  readonly score: DialogueScore | null;
}

export async function runDialogue(input: {
  card: PersonaCard;
  simulate: SimulateFn;
  respond: RespondFn;
  phoneNames: readonly string[];
  brands: readonly string[];
}): Promise<DialogueRecord> {
  const { card } = input;
  const turns: DialogueRecord['turns'][number][] = [];
  let state: UserRequirements | null = null;
  let note: string | undefined;
  let discarded = false;
  let error: string | null = null;
  for (let turn = 1; turn <= card.maxTurns; turn += 1) {
    try {
      const message = (
        await input.simulate(buildSimulatorPrompt(card, turn, { assistantNote: note }))
      ).trim();
      const flags = detectLeakage({
        message,
        card,
        turn,
        phoneNames: input.phoneNames,
        brands: input.brands,
      });
      if (isDiscarding(flags)) {
        discarded = true;
        turns.push({ turn, message, flags, state: null, pickSlugs: [], acceptable: false });
        break;
      }
      const r = await input.respond(message, state, turn);
      state = r.requirements;
      note =
        r.pickSlugs.length > 0
          ? `it suggested ${r.pickSlugs.length} phones`
          : 'it suggested no phones';
      turns.push({
        turn,
        message,
        flags,
        state: r.requirements,
        pickSlugs: r.pickSlugs,
        acceptable: r.acceptable,
      });
    } catch (e) {
      error = e instanceof Error ? e.message.slice(0, 200) : 'error';
      break;
    }
  }
  const earlyReveal = turns.some((t) => t.flags.some((f) => f.kind === 'early-reveal'));
  return {
    cardId: card.id,
    turns,
    discarded,
    earlyReveal,
    error,
    score: discarded || error ? null : scoreDialogue(card, turns),
  };
}
