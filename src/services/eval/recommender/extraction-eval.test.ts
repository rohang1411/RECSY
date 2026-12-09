/**
 * Tests for the extraction evaluation loop and its summary.
 *
 * Contents: single-turn scoring, multi-turn replay with state passed forward, error handling, per-slot rates.
 *
 * Notes: Plan 35 WP-13. The fake extractor returns fixed requirements and records what it was given.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { extractionExpectedSchema } from '@/services/eval/gold/task-gold';
import type { UserRequirements } from '@/services/recommender/requirements-schema';

import { runExtractionCase, summarizeExtraction, type Extractor } from './extraction-eval';

const reqs = (max: number | null): UserRequirements => ({
  budget_usd: max === null ? null : { max },
  budget_local: null,
  priorities: [{ aspect: 'camera', weight: 1 }],
  must_haves: [],
  deal_breakers: [],
  use_cases: [],
  brand_preference: { liked: [], disliked: [] },
  confidence: 0.9,
  clarifying_question: undefined,
});

const exp = (o: object) => extractionExpectedSchema.parse(o);

describe('runExtractionCase', () => {
  it('scores a single message', async () => {
    const extract: Extractor = async () => reqs(600);
    const r = await runExtractionCase({
      queryId: 'q1',
      priorTurns: [],
      message: 'camera phone under $600',
      expected: exp({ budget_max_usd: 600, aspects: ['camera'] }),
      extract,
    });
    expect(r.multiTurn).toBe(false);
    expect(r.fields.map((f) => [f.field, f.ok])).toEqual([
      ['budget_max', true],
      ['aspects', true],
      ['clarification', true],
    ]);
  });

  it('replays prior turns and passes the state forward', async () => {
    const seen: { message: string; previousMax: number | null | undefined }[] = [];
    const extract: Extractor = async (message, previous) => {
      seen.push({
        message,
        previousMax: previous === null ? undefined : (previous.budget_usd?.max ?? null),
      });
      return message.includes('actually') ? reqs(600) : reqs(800);
    };
    const r = await runExtractionCase({
      queryId: 'q2',
      priorTurns: ['camera phone under $800'],
      message: 'actually under $600',
      expected: exp({ budget_max_usd: 600 }),
      extract,
    });
    expect(seen).toEqual([
      { message: 'camera phone under $800', previousMax: undefined },
      { message: 'actually under $600', previousMax: 800 },
    ]);
    expect(r.multiTurn).toBe(true);
    expect(r.fields.find((f) => f.field === 'budget_max')?.ok).toBe(true);
  });

  it('records an error instead of throwing', async () => {
    const r = await runExtractionCase({
      queryId: 'q3',
      priorTurns: [],
      message: 'x y z',
      expected: exp({}),
      extract: async () => {
        throw new Error('quota');
      },
    });
    expect(r.error).toContain('quota');
    expect(r.requirements).toBeNull();
  });
});

describe('summarizeExtraction', () => {
  it('computes per-slot rates and leaves errored cases out', async () => {
    const good: Extractor = async () => reqs(600);
    const mk = (id: string, max: number, turns: string[] = []) =>
      runExtractionCase({
        queryId: id,
        priorTurns: turns,
        message: 'm',
        expected: exp({ budget_max_usd: max }),
        extract: good,
      });
    const outcomes = [
      await mk('a', 600), // right
      await mk('b', 900), // wrong budget
      await mk('c', 600, ['first']), // right, multi-turn
      await runExtractionCase({
        queryId: 'e',
        priorTurns: [],
        message: 'm',
        expected: exp({}),
        extract: async () => {
          throw new Error('x');
        },
      }),
    ];
    const s = summarizeExtraction(outcomes);
    expect(s.cases).toBe(4);
    expect(s.errors).toBe(1);
    expect(s.perSlot.budget_max).toMatchObject({ ok: 2, total: 3 });
    expect(s.allSlots).toMatchObject({ ok: 2, total: 3 });
    expect(s.singleTurnAllSlots).toMatchObject({ ok: 1, total: 2 });
    expect(s.multiTurnAllSlots).toMatchObject({ ok: 1, total: 1 });
    expect(s.allSlots.ci95![0]).toBeLessThan(2 / 3);
  });
});
