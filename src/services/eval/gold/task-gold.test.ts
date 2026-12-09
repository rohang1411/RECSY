/**
 * Tests for the extraction and recommendation gold schemas and the extraction scorer.
 *
 * Contents: schema strictness, field-level scoring cases worked by hand, aggregation counts.
 *
 * Notes: Plan 35 WP-10. Expected values are written out in each case, not computed from the scorer.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { UserRequirements } from '@/services/recommender/requirements-schema';

import {
  aggregateExtraction,
  extractionGoldSchema,
  recommendationGoldSchema,
  scoreExtraction,
  extractionExpectedSchema,
} from './task-gold';

const base: UserRequirements = {
  budget_usd: { max: 600 },
  budget_local: null,
  priorities: [
    { aspect: 'camera', weight: 0.5 },
    { aspect: 'battery', weight: 0.3 },
    { aspect: 'value', weight: 0.2 },
  ],
  must_haves: ['wireless charging'],
  deal_breakers: [],
  use_cases: [],
  brand_preference: { liked: ['Google'], disliked: ['Xiaomi'] },
  confidence: 0.9,
  form_factor: { foldable: false },
  clarifying_question: undefined,
};

const exp = (o: object) => extractionExpectedSchema.parse(o);

describe('gold schemas', () => {
  it('rejects unknown keys and bad ids', () => {
    expect(extractionGoldSchema.safeParse({ id: 'abc', expected: {} }).success).toBe(false);
    expect(
      extractionGoldSchema.safeParse({ id: 'aaaaaaaaaaaa', expected: { budget: 5 } }).success,
    ).toBe(false);
    expect(recommendationGoldSchema.safeParse({ id: 'aaaaaaaaaaaa', extra: 1 }).success).toBe(
      false,
    );
  });
});

describe('scoreExtraction', () => {
  it('scores only the fields the gold states', () => {
    const r = scoreExtraction(exp({ budget_max_usd: 600 }), base);
    expect(r.map((f) => f.field)).toEqual(['budget_max', 'clarification']);
    expect(r.every((f) => f.ok)).toBe(true);
  });

  it('allows a 1 percent budget tolerance but not 2 percent', () => {
    expect(scoreExtraction(exp({ budget_max_usd: 604 }), base)[0]?.ok).toBe(true);
    expect(scoreExtraction(exp({ budget_max_usd: 612 }), base)[0]?.ok).toBe(false);
  });

  it('compares aspects as the top-N set, ignoring order and case', () => {
    expect(scoreExtraction(exp({ aspects: ['battery', 'camera'] }), base)[0]?.ok).toBe(true);
    expect(scoreExtraction(exp({ aspects: ['camera', 'value'] }), base)[0]?.ok).toBe(false);
  });

  it('flags a wrong disliked brand and a wrong foldable flag', () => {
    const r = scoreExtraction(exp({ brands_disliked: ['Samsung'], foldable: true }), base);
    expect(r.find((f) => f.field === 'brands_disliked')?.ok).toBe(false);
    expect(r.find((f) => f.field === 'foldable')?.ok).toBe(false);
  });

  it('requires a clarifying question exactly when gold says so', () => {
    expect(scoreExtraction(exp({ needs_clarification: true }), base)[0]?.ok).toBe(false);
    const asked = { ...base, clarifying_question: 'What is your budget?' };
    expect(scoreExtraction(exp({ needs_clarification: true }), asked)[0]?.ok).toBe(true);
  });

  it('checks must-have terms against must_haves and deal_breakers', () => {
    expect(scoreExtraction(exp({ must_have_terms: ['wireless'] }), base)[0]?.ok).toBe(true);
    expect(scoreExtraction(exp({ must_have_terms: ['nfc'] }), base)[0]?.ok).toBe(false);
  });
});

describe('aggregateExtraction', () => {
  it('counts per field and fully correct messages', () => {
    const a = scoreExtraction(exp({ budget_max_usd: 600 }), base);
    const b = scoreExtraction(exp({ budget_max_usd: 900 }), base);
    const agg = aggregateExtraction([a, b]);
    expect(agg.messages).toBe(2);
    expect(agg.allCorrect).toBe(1);
    expect(agg.perField.budget_max).toEqual({ ok: 1, total: 2 });
    expect(agg.perField.clarification).toEqual({ ok: 2, total: 2 });
  });
});
