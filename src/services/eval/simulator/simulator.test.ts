/**
 * Tests for the multi-turn simulator: persona cards, prompt contents, leakage classifier, metrics, driver.
 *
 * Contents: cardFromGold, buildSimulatorPrompt, detectLeakage, scoreDialogue, summarizeDialogues, runDialogue.
 *
 * Notes: Plan 35 WP-15. Uses fake simulate and respond functions; no database or LLM.
 *
 * Used by: `pnpm vitest run src/services/eval/simulator`.
 */
import { describe, expect, it } from 'vitest';

import type { UserRequirements } from '@/services/recommender/requirements-schema';
import type { RecommendationGold } from '@/services/eval/gold/task-gold';

import { runDialogue } from './dialogue';
import { detectLeakage, isDiscarding } from './leakage';
import { scoreDialogue, slotPresent, summarizeDialogues, type DialogueTurn } from './metrics';
import { budgetAtTurn, buildSimulatorPrompt, cardFromGold, factsAtTurn } from './persona-card';

const gold: RecommendationGold = {
  id: 'aaaaaaaaaaaa',
  budget_max_usd: 400,
  hard_features: ['nfc', 'wireless_charging'],
  priorities: ['camera', 'battery'],
  platform: 'ios',
};

const req = (over: Partial<UserRequirements> = {}): UserRequirements => ({
  budget_usd: null,
  budget_local: null,
  priorities: [],
  must_haves: [],
  deal_breakers: [],
  use_cases: [],
  brand_preference: { liked: [], disliked: [] },
  confidence: 1,
  clarifying_question: undefined,
  ...over,
});

describe('cardFromGold', () => {
  it('reveals budget and first priority at turn 1 and spreads the rest over later turns', () => {
    const card = cardFromGold(gold, 1);
    expect(
      factsAtTurn(card, 1)
        .map((s) => s.kind)
        .sort(),
    ).toEqual(['budget', 'priority']);
    const later = card.slots.filter((s) => s.revealTurn > 1);
    expect(later).toHaveLength(4);
    expect(Math.max(...later.map((s) => s.revealTurn))).toBeLessThanOrEqual(4);
    expect(card.slots.map((s) => s.value)).toEqual(
      expect.arrayContaining(['nfc', 'ios', 'battery']),
    );
  });

  it('is deterministic per seed and has no mutation unless asked', () => {
    expect(cardFromGold(gold, 7)).toEqual(cardFromGold(gold, 7));
    expect(cardFromGold(gold, 7).mutation).toBeNull();
  });

  it('schedules a budget change after the last reveal that moves the budget by about a quarter', () => {
    const card = cardFromGold(gold, 3, { withMutation: true });
    const last = Math.max(...card.slots.map((s) => s.revealTurn));
    expect(card.mutation!.atTurn).toBe(last + 1);
    expect([300, 500]).toContain(card.mutation!.newBudget);
    expect(card.maxTurns).toBe(card.mutation!.atTurn);
    expect(budgetAtTurn(card, last)).toBe(400);
    expect(budgetAtTurn(card, last + 1)).toBe(card.mutation!.newBudget);
  });
});

describe('buildSimulatorPrompt', () => {
  it('contains only facts of this turn and never the later ones or catalog words', () => {
    const card = cardFromGold(gold, 1);
    const p1 = buildSimulatorPrompt(card, 1);
    expect(p1.user).toContain('$400');
    expect(p1.user).toContain('camera');
    for (const later of card.slots.filter((s) => s.revealTurn > 1)) {
      expect(p1.user.toLowerCase()).not.toContain(
        String(later.value).replace('_', ' ').toLowerCase(),
      );
    }
    expect(p1.system).toMatch(/never name a phone model/i);
  });

  it('tells the simulator about a budget change on the mutation turn', () => {
    const card = cardFromGold(gold, 3, { withMutation: true });
    const p = buildSimulatorPrompt(card, card.mutation!.atTurn);
    expect(p.user).toContain(`$${card.mutation!.newBudget}`);
    expect(p.user).toMatch(/replaces your earlier budget/);
  });
});

describe('detectLeakage', () => {
  const card = cardFromGold(gold, 1);
  const base = { card, phoneNames: ['Pixel 9 Pro', 'Galaxy S24'], brands: ['Samsung', 'Google'] };

  it('flags a catalog phone name, a brand outside the card and spec numbers', () => {
    const a = detectLeakage({
      ...base,
      turn: 1,
      message: 'I saw the Pixel 9 Pro and it looks good',
    });
    expect(a.some((f) => f.kind === 'phone-name')).toBe(true);
    expect(isDiscarding(a)).toBe(true);
    const b = detectLeakage({
      ...base,
      turn: 1,
      message: 'Maybe something from Samsung, up to $400',
    });
    expect(b.map((f) => f.kind)).toContain('brand');
    const c = detectLeakage({
      ...base,
      turn: 1,
      message: 'I want 5000 mAh and a Snapdragon chip, $400',
    });
    expect(c.filter((f) => f.kind === 'spec').length).toBeGreaterThanOrEqual(2);
  });

  it('flags a price that is not on the card but accepts the card budget', () => {
    expect(isDiscarding(detectLeakage({ ...base, turn: 1, message: 'My budget is $400' }))).toBe(
      false,
    );
    expect(isDiscarding(detectLeakage({ ...base, turn: 1, message: 'Around $999 would do' }))).toBe(
      true,
    );
  });

  it('allows platform words only when the card has that platform', () => {
    const ok = detectLeakage({
      ...base,
      phoneNames: ['iPhone'],
      brands: ['Apple'],
      turn: 4,
      message: 'I want an iPhone from Apple',
    });
    expect(isDiscarding(ok)).toBe(false);
    const androidCard = cardFromGold({ ...gold, platform: 'android' }, 1);
    const bad = detectLeakage({
      ...base,
      card: androidCard,
      phoneNames: ['iPhone'],
      brands: ['Apple'],
      turn: 4,
      message: 'maybe an iPhone',
    });
    expect(isDiscarding(bad)).toBe(true);
  });

  it('reports an early reveal without discarding', () => {
    const f = detectLeakage({
      ...base,
      turn: 1,
      message: 'I want a good camera, and wireless charging, $400',
    });
    const kinds = f.map((x) => x.kind);
    expect(kinds).toContain('early-reveal');
    expect(isDiscarding(f)).toBe(false);
  });

  it('does not flag a clean message', () => {
    expect(
      detectLeakage({
        ...base,
        turn: 1,
        message: 'I need a phone with a great camera, budget is $400.',
      }),
    ).toEqual([]);
  });
});

describe('metrics', () => {
  const card = cardFromGold(gold, 1, { withMutation: true });
  const lastReveal = Math.max(...card.slots.map((s) => s.revealTurn));

  const fullState = (budget: number): UserRequirements =>
    req({
      budget_usd: { max: budget },
      priorities: [
        { aspect: 'camera', weight: 0.6 },
        { aspect: 'battery', weight: 0.4 },
      ],
      must_haves: ['nfc', 'wireless charging', 'iPhone'],
    });

  it('slotPresent checks each slot kind', () => {
    const s = fullState(400);
    const ctx = { heldBudget: 400, priorityCount: 2 };
    const slot = (
      kind: 'budget' | 'priority' | 'feature' | 'platform',
      value: string | number,
    ) => ({ kind, value, revealTurn: 1 });
    expect(slotPresent(slot('budget', 400), s, ctx)).toBe(true);
    expect(slotPresent(slot('budget', 400), fullState(500), ctx)).toBe(false);
    expect(slotPresent(slot('priority', 'battery'), s, ctx)).toBe(true);
    expect(slotPresent(slot('priority', 'display'), s, ctx)).toBe(false);
    expect(slotPresent(slot('feature', 'wireless_charging'), s, ctx)).toBe(true);
    expect(slotPresent(slot('feature', 'esim'), s, ctx)).toBe(false);
    expect(slotPresent(slot('platform', 'ios'), s, ctx)).toBe(true);
    expect(slotPresent(slot('platform', 'android'), s, ctx)).toBe(false);
  });

  it('counts capture, retention, mutation and turns to an acceptable pick', () => {
    const turns: DialogueTurn[] = [];
    for (let t = 1; t <= card.maxTurns; t += 1) {
      const newBudget = card.mutation!.newBudget;
      turns.push({
        turn: t,
        state: fullState(t >= card.mutation!.atTurn ? newBudget : 400),
        pickSlugs: t >= lastReveal ? ['p1'] : [],
        acceptable: t >= lastReveal,
      });
    }
    const s = scoreDialogue(card, turns);
    expect(s.captureOk).toBe(s.captureChecked);
    expect(s.retentionOk).toBe(s.retentionChecked);
    expect(s.retentionChecked).toBeGreaterThan(0);
    expect(s.mutationResponsive).toBe(true);
    expect(s.turnsToAcceptable).toBe(lastReveal);
  });

  it('detects a forgotten slot and an ignored budget change', () => {
    const turns: DialogueTurn[] = [];
    for (let t = 1; t <= card.maxTurns; t += 1) {
      turns.push({
        turn: t,
        state: t === 2 ? req({ budget_usd: { max: 400 } }) : fullState(400),
        pickSlugs: [],
        acceptable: false,
      });
    }
    const s = scoreDialogue(card, turns);
    expect(s.retentionOk).toBeLessThan(s.retentionChecked);
    expect(s.mutationResponsive).toBe(false);
    expect(s.turnsToAcceptable).toBeNull();
  });

  it('summarizes with intervals and leaves discarded dialogues out of the rates', () => {
    const good = {
      captureChecked: 4,
      captureOk: 4,
      retentionChecked: 6,
      retentionOk: 3,
      mutationResponsive: true,
      turnsToAcceptable: 3,
      turns: 4,
    };
    const s = summarizeDialogues([
      { discarded: false, earlyReveal: false, score: good },
      {
        discarded: false,
        earlyReveal: true,
        score: { ...good, mutationResponsive: false, turnsToAcceptable: null },
      },
      { discarded: true, earlyReveal: false, score: null },
    ]);
    expect(s.dialogues).toBe(3);
    expect(s.discardRate.num).toBe(1);
    expect(s.retention).toMatchObject({ num: 6, den: 12, value: 0.5 });
    expect(s.retention.ci95![0]).toBeLessThan(0.5);
    expect(s.mutation).toMatchObject({ num: 1, den: 2 });
    expect(s.acceptableWithinMax).toMatchObject({ num: 1, den: 2 });
    expect(s.medianTurnsToAcceptable).toBe(3);
    expect(s.earlyRevealDialogues).toBe(1);
  });

  it('returns null rates when nothing could be checked', () => {
    const s = summarizeDialogues([{ discarded: true, earlyReveal: false, score: null }]);
    expect(s.retention.value).toBeNull();
    expect(s.medianTurnsToAcceptable).toBeNull();
  });
});

describe('runDialogue', () => {
  const names = { phoneNames: ['Pixel 9 Pro'], brands: ['Samsung'] };

  it('runs every scheduled turn, builds prompts from the card, and scores the result', async () => {
    const card = cardFromGold(gold, 1);
    const prompts: string[] = [];
    let n = 0;
    const rec = await runDialogue({
      card,
      ...names,
      simulate: async (p) => {
        prompts.push(p.user);
        n += 1;
        return `message ${n}`;
      },
      respond: async (_m, _prev, turn) => ({
        requirements: req({
          budget_usd: { max: 400 },
          priorities: [{ aspect: 'camera', weight: 1 }],
        }),
        pickSlugs: turn >= 3 ? ['x'] : [],
        acceptable: turn >= 3,
      }),
    });
    expect(rec.turns).toHaveLength(card.maxTurns);
    expect(rec.discarded).toBe(false);
    expect(rec.score!.turnsToAcceptable).toBe(3);
    expect(prompts[0]).toContain('$400');
    expect(prompts[0]).not.toMatch(/nfc|wireless|iphone/i);
  });

  it('stops and discards when the simulator leaks a phone name', async () => {
    const card = cardFromGold(gold, 1);
    let responded = 0;
    const rec = await runDialogue({
      card,
      ...names,
      simulate: async () => 'The Pixel 9 Pro looks great',
      respond: async () => {
        responded += 1;
        return { requirements: req(), pickSlugs: [], acceptable: false };
      },
    });
    expect(rec.discarded).toBe(true);
    expect(rec.score).toBeNull();
    expect(responded).toBe(0);
    expect(rec.turns).toHaveLength(1);
  });

  it('records an error and no score when a call throws', async () => {
    const card = cardFromGold(gold, 1);
    const rec = await runDialogue({
      card,
      ...names,
      simulate: async () => 'ok $400 camera',
      respond: async () => {
        throw new Error('boom');
      },
    });
    expect(rec.error).toBe('boom');
    expect(rec.score).toBeNull();
  });
});
