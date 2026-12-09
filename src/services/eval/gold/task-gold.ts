/**
 * Gold labels for the extraction and recommendation tasks, and the scorer for extraction.
 *
 * Contents: `extractionGoldSchema`, `recommendationGoldSchema`, `scoreExtraction` and `aggregateExtraction`.
 *
 * Notes: Plan 35 WP-10. Gold files live in the private store (`work/wp10/extraction-gold.jsonl` and
 * `recommendation-gold.jsonl`), keyed by the query ID in `queries.jsonl`. Extraction gold lists only fields a
 * message states or clearly implies, so the scorer checks field by field and a field the gold leaves out is not
 * scored. Aspects are compared as sets (the model's top priorities, not their exact weights). Budgets match
 * within 1 percent. Recommendation gold holds constraints only: the feasible set is computed at eval time from
 * verified catalog specs by the deterministic matrix in `src/services/recommender/hard-features.ts`, so no spec
 * fact is hand-copied here. Pairwise preferences between feasible phones need a human and are not authored here.
 *
 * Used by: `scripts/eval-gold.ts` (extraction scoring, future) and the WP-11 extraction eval.
 */
import { z } from 'zod';

import { ASPECT_NAMES } from '@/lib/constants';
import type { UserRequirements } from '@/services/recommender/requirements-schema';

const aspect = z.enum(ASPECT_NAMES);

export const extractionExpectedSchema = z
  .object({
    budget_max_usd: z.number().positive().optional(),
    budget_min_usd: z.number().nonnegative().optional(),
    /** Currency the user wrote, when not USD (for example INR); checked against `budget_local`. */
    currency: z.string().length(3).optional(),
    /** The aspects the message puts first, in any order (at most three). */
    aspects: z.array(aspect).max(3).default([]),
    brands_liked: z.array(z.string()).default([]),
    brands_disliked: z.array(z.string()).default([]),
    foldable: z.boolean().optional(),
    weight_max_g: z.number().positive().optional(),
    /** Terms that must show up in must_haves or deal_breakers (lowercase substrings). */
    must_have_terms: z.array(z.string()).default([]),
    /** True when the message is too vague and a clarifying question is the right output. */
    needs_clarification: z.boolean().default(false),
  })
  .strict();
export type ExtractionExpected = z.infer<typeof extractionExpectedSchema>;

export const extractionGoldSchema = z
  .object({
    id: z.string().regex(/^[0-9a-f]{12}$/),
    /** Earlier user turns for multi-turn edits, oldest first. The query text is the final turn. */
    prior_turns: z.array(z.string()).default([]),
    expected: extractionExpectedSchema,
  })
  .strict();
export type ExtractionGold = z.infer<typeof extractionGoldSchema>;

export const recommendationGoldSchema = z
  .object({
    id: z.string().regex(/^[0-9a-f]{12}$/),
    budget_max_usd: z.number().positive().optional(),
    /** Hard features by the names in `hard-features.ts` (for example `nfc`, `wireless_charging`). */
    hard_features: z.array(z.string()).default([]),
    platform: z.enum(['android', 'ios']).optional(),
    foldable: z.boolean().optional(),
    /** Aspects that matter most to this persona, strongest first. */
    priorities: z.array(aspect).max(3).default([]),
  })
  .strict();
export type RecommendationGold = z.infer<typeof recommendationGoldSchema>;

export interface FieldResult {
  readonly field: string;
  readonly ok: boolean;
}

const sameSet = (a: readonly string[], b: readonly string[]) => {
  const norm = (xs: readonly string[]) =>
    [...new Set(xs.map((x) => x.trim().toLowerCase()))].sort();
  const x = norm(a);
  const y = norm(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

const within1pct = (want: number, got: number | undefined) =>
  got !== undefined && Math.abs(got - want) <= want * 0.01;

/** Score one extraction against its gold. Only fields the gold states are scored. */
export function scoreExtraction(
  expected: ExtractionExpected,
  got: UserRequirements,
): FieldResult[] {
  const out: FieldResult[] = [];
  const push = (field: string, ok: boolean) => out.push({ field, ok });

  if (expected.currency && expected.currency !== 'USD') {
    push(
      'budget_local',
      got.budget_local?.currency?.toUpperCase() === expected.currency &&
        (expected.budget_max_usd === undefined || got.budget_local.max > 0),
    );
  } else if (expected.budget_max_usd !== undefined) {
    push('budget_max', within1pct(expected.budget_max_usd, got.budget_usd?.max));
  }
  if (expected.budget_min_usd !== undefined) {
    push('budget_min', within1pct(expected.budget_min_usd, got.budget_usd?.min));
  }
  if (expected.aspects.length > 0) {
    const top = [...got.priorities]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, expected.aspects.length)
      .map((p) => p.aspect);
    push('aspects', sameSet(top, expected.aspects));
  }
  if (expected.brands_liked.length > 0) {
    push('brands_liked', sameSet(got.brand_preference.liked, expected.brands_liked));
  }
  if (expected.brands_disliked.length > 0) {
    push('brands_disliked', sameSet(got.brand_preference.disliked, expected.brands_disliked));
  }
  if (expected.foldable !== undefined)
    push('foldable', got.form_factor?.foldable === expected.foldable);
  if (expected.weight_max_g !== undefined) {
    push('weight_max_g', within1pct(expected.weight_max_g, got.form_factor?.weight_max_g));
  }
  if (expected.must_have_terms.length > 0) {
    const text = [...got.must_haves, ...got.deal_breakers].join(' | ').toLowerCase();
    push(
      'must_have_terms',
      expected.must_have_terms.every((t) => text.includes(t.toLowerCase())),
    );
  }
  push('clarification', expected.needs_clarification === Boolean(got.clarifying_question));
  return out;
}

export interface ExtractionAggregate {
  readonly messages: number;
  /** Messages where every scored field was correct. */
  readonly allCorrect: number;
  readonly perField: Record<string, { ok: number; total: number }>;
}

export function aggregateExtraction(
  results: readonly (readonly FieldResult[])[],
): ExtractionAggregate {
  const perField: Record<string, { ok: number; total: number }> = {};
  let allCorrect = 0;
  for (const r of results) {
    if (r.every((f) => f.ok)) allCorrect += 1;
    for (const f of r) {
      const cur = (perField[f.field] ??= { ok: 0, total: 0 });
      cur.total += 1;
      if (f.ok) cur.ok += 1;
    }
  }
  return { messages: results.length, allCorrect, perField };
}
