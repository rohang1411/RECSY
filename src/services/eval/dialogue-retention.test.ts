import { describe, expect, it } from 'vitest';
import { mergeUserRequirements } from '@/services/recommender/requirements-merge';
import type { UserRequirements } from '@/services/recommender/requirements-schema';

describe('Multi-Turn Dialogue State Tracking & Slot-Locking Guards', () => {
  it('keeps all five constraints locked across a 5-turn intake', () => {
    // Simulate a 5-turn conversational intake session:
    // Turn 1: User sets budget and platform ("Looking for an Android phone under $700")
    // Turn 2: User adds camera priority ("I take a lot of pet and portrait photos")
    // Turn 3: User excludes brand ("I do not want Samsung")
    // Turn 4: User specifies form factor ("Prefer a compact phone under 6.3 inches")
    // Turn 5: User adds battery must-have ("Must last all day with fast charging")

    // Trace with RECSY deterministic slot-locking guards
    let state: UserRequirements | null = null;

    // Turn 1
    state = mergeUserRequirements({
      previous: null,
      extracted: {
        budget_usd: { max: 700 },
        priorities: [],
        must_haves: ['Android'],
        deal_breakers: [],
        use_cases: [],
        brand_preference: { liked: [], disliked: [] },
        confidence: 0.9,
        clarifying_question: undefined,
      },
      userMessage: 'Looking for an Android phone under $700',
    });
    expect(state.budget_usd?.max).toBe(700);
    expect(state.must_haves).toContain('Android');

    // Turn 2
    state = mergeUserRequirements({
      previous: state,
      extracted: {
        budget_usd: null,
        priorities: [{ aspect: 'camera', weight: 1.0 }],
        must_haves: [],
        deal_breakers: [],
        use_cases: ['pet photos', 'portrait'],
        brand_preference: { liked: [], disliked: [] },
        confidence: 0.85,
        clarifying_question: undefined,
      },
      userMessage: 'I take a lot of pet and portrait photos',
    });
    expect(state.budget_usd?.max).toBe(700); // Locked from Turn 1
    expect(state.must_haves).toContain('Android'); // Locked from Turn 1
    expect(state.priorities.some((p) => p.aspect === 'camera')).toBe(true);

    // Turn 3
    state = mergeUserRequirements({
      previous: state,
      extracted: {
        budget_usd: null,
        priorities: [],
        must_haves: [],
        deal_breakers: [],
        use_cases: [],
        brand_preference: { liked: [], disliked: ['Samsung'] },
        confidence: 0.9,
        clarifying_question: undefined,
      },
      userMessage: 'I do not want Samsung',
    });
    expect(state.budget_usd?.max).toBe(700); // Locked
    expect(state.must_haves).toContain('Android'); // Locked
    expect(state.brand_preference.disliked).toContain('Samsung'); // Locked from Turn 3

    // Turn 4
    state = mergeUserRequirements({
      previous: state,
      extracted: {
        budget_usd: null,
        form_factor: { screen_size_range_in: [5.8, 6.3] },
        priorities: [],
        must_haves: [],
        deal_breakers: [],
        use_cases: [],
        brand_preference: { liked: [], disliked: [] },
        confidence: 0.88,
        clarifying_question: undefined,
      },
      userMessage: 'Prefer a compact phone under 6.3 inches',
    });
    expect(state.budget_usd?.max).toBe(700); // Locked
    expect(state.must_haves).toContain('Android'); // Locked
    expect(state.brand_preference.disliked).toContain('Samsung'); // Locked
    expect(state.form_factor).toBeDefined();

    // Turn 5
    state = mergeUserRequirements({
      previous: state,
      extracted: {
        budget_usd: null,
        priorities: [{ aspect: 'battery', weight: 0.8 }],
        must_haves: ['all-day battery'],
        deal_breakers: [],
        use_cases: [],
        brand_preference: { liked: [], disliked: [] },
        confidence: 0.9,
        clarifying_question: undefined,
      },
      userMessage: 'Must last all day with fast charging',
    });

    // Check all 5 active constraints in final state
    const slotsVerified = [
      state.budget_usd?.max === 700, // Turn 1 slot
      state.must_haves.includes('Android'), // Turn 1 slot
      state.priorities.some((p) => p.aspect === 'camera'), // Turn 2 slot
      state.brand_preference.disliked.includes('Samsung'), // Turn 3 slot
      state.form_factor != null, // Turn 4 slot
    ];

    expect(slotsVerified.every(Boolean)).toBe(true);

    // Behavior check only: no baseline comparison is made here.
  });

  it('clears a superfluous clarifying question once budget and priority are known', () => {
    // When actionable facts (budget + priority) are merged, clarifying_question is automatically cleared
    const message = 'I want a phone under $500 for good camera';
    const merged = mergeUserRequirements({
      previous: null,
      extracted: {
        budget_usd: { max: 500 },
        priorities: [{ aspect: 'camera', weight: 1.0 }],
        must_haves: [],
        deal_breakers: [],
        use_cases: [],
        brand_preference: { liked: [], disliked: [] },
        confidence: 0.9,
        clarifying_question: 'What is your preferred brand?', // LLM generated superfluous question
      },
      userMessage: message,
    });

    // hasActionableFacts clears the superfluous clarifying question because budget and camera priority are satisfied
    expect(merged.clarifying_question).toBeUndefined();
  });
});
