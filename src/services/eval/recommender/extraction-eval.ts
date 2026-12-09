/**
 * Extraction evaluation: run the requirement extractor over gold messages and score each slot.
 *
 * Contents: `runExtractionCase`, `ExtractionOutcome`, `summarizeExtraction` and `ExtractionSummary`.
 *
 * Notes: Plan 35 WP-13. The extractor is injected, so the script passes the production `extractUserRequirements`
 * and tests pass a fake. A multi-turn case replays its earlier turns first and feeds each result in as the
 * previous state, the way a session does, then scores the state after the final message. A case that throws is
 * recorded with its error and left out of the rates. Scoring is `scoreExtraction` from the gold module: exact
 * match per slot (aspects as the top-N set, budgets within 1 percent), so each slot figure is an accuracy over the
 * cases whose gold states that slot, not a token-level F1. Intervals are Wilson 95% intervals. Outcomes hold
 * extracted requirements derived from gold messages, so they stay in the private store.
 *
 * Used by: `scripts/eval-recommender.ts`.
 */
import {
  aggregateExtraction,
  scoreExtraction,
  type ExtractionExpected,
  type FieldResult,
} from '@/services/eval/gold/task-gold';
import type { UserRequirements } from '@/services/recommender/requirements-schema';

import { wilsonInterval } from '../run-record';

export type Extractor = (
  message: string,
  previous: UserRequirements | null,
) => Promise<UserRequirements>;

export interface ExtractionOutcome {
  readonly queryId: string;
  readonly multiTurn: boolean;
  readonly requirements: UserRequirements | null;
  readonly fields: readonly FieldResult[];
  readonly error: string | null;
}

export async function runExtractionCase(input: {
  queryId: string;
  priorTurns: readonly string[];
  message: string;
  expected: ExtractionExpected;
  extract: Extractor;
}): Promise<ExtractionOutcome> {
  let state: UserRequirements | null = null;
  try {
    for (const turn of input.priorTurns) state = await input.extract(turn, state);
    state = await input.extract(input.message, state);
  } catch (e) {
    return {
      queryId: input.queryId,
      multiTurn: input.priorTurns.length > 0,
      requirements: null,
      fields: [],
      error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : String(e).slice(0, 300),
    };
  }
  return {
    queryId: input.queryId,
    multiTurn: input.priorTurns.length > 0,
    requirements: state,
    fields: scoreExtraction(input.expected, state),
    error: null,
  };
}

export interface Rate {
  readonly ok: number;
  readonly total: number;
  readonly value: number | null;
  readonly ci95: [number, number] | null;
}

const rate = (ok: number, total: number): Rate =>
  total === 0
    ? { ok, total, value: null, ci95: null }
    : { ok, total, value: ok / total, ci95: wilsonInterval(ok, total) };

export interface ExtractionSummary {
  readonly cases: number;
  readonly errors: number;
  /** Cases where every scored slot was right. */
  readonly allSlots: Rate;
  readonly perSlot: Readonly<Record<string, Rate>>;
  readonly singleTurnAllSlots: Rate;
  readonly multiTurnAllSlots: Rate;
}

export function summarizeExtraction(outcomes: readonly ExtractionOutcome[]): ExtractionSummary {
  const ok = outcomes.filter((o) => o.error === null);
  const agg = aggregateExtraction(ok.map((o) => o.fields));
  const allRight = (xs: readonly ExtractionOutcome[]) =>
    xs.filter((o) => o.fields.every((f) => f.ok)).length;
  const single = ok.filter((o) => !o.multiTurn);
  const multi = ok.filter((o) => o.multiTurn);
  return {
    cases: outcomes.length,
    errors: outcomes.length - ok.length,
    allSlots: rate(agg.allCorrect, agg.messages),
    perSlot: Object.fromEntries(
      Object.entries(agg.perField).map(([k, v]) => [k, rate(v.ok, v.total)]),
    ),
    singleTurnAllSlots: rate(allRight(single), single.length),
    multiTurnAllSlots: rate(allRight(multi), multi.length),
  };
}
