/**
 * Tests for the model-based answer support check (Plan 35 WP-23).
 *
 * Contents: sentence extraction, prompt building, verdict mapping and fail-open behaviour with a fake `structured`.
 *
 * Notes: the flag is read from `@/env`, which is mocked here; no model is called.
 *
 * Used by: `pnpm test`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const flag = vi.hoisted(() => ({ on: true }));
vi.mock('@/env', () => ({
  env: {
    get ANSWER_SUPPORT_CHECK() {
      return flag.on;
    },
    LLM_FAST_MODEL: 'fast-model',
  },
}));

import { buildSupportPrompt, checkAnswerSupport, citedSentences } from './support-check';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const answer = `The battery is 5000 mAh [c:${A}]. It charges at 120 W [c:${B}]. Overall it is a solid phone.`;
const chunks = [
  { chunkId: A, text: 'The battery holds 5000 mAh.' },
  { chunkId: B, text: 'Charging peaks at 67 W.' },
];

function fakeLlm(value: unknown, fail = false) {
  const structured = vi.fn(async (_input: unknown) => {
    if (fail) throw new Error('boom');
    return { value, usage: { tokensIn: 0, tokensOut: 0 }, model: 'm', cached: false, attempts: 1 };
  });
  return { llm: { structured } as never, structured };
}

beforeEach(() => {
  flag.on = true;
});

describe('citedSentences', () => {
  it('keeps only sentences with a citation, without tags', () => {
    const s = citedSentences(answer);
    expect(s.map((x) => x.text)).toEqual(['The battery is 5000 mAh .', 'It charges at 120 W .']);
    expect(s[1]!.chunkIds).toEqual([B]);
  });
});

describe('buildSupportPrompt', () => {
  it('includes each cited source once and numbers the claims', () => {
    const prompt = buildSupportPrompt(
      citedSentences(answer),
      new Map(chunks.map((c) => [c.chunkId, c.text])),
    );
    expect(prompt).toContain(`<source id="${A}">The battery holds 5000 mAh.</source>`);
    expect(prompt).toContain('[1] (cites');
  });
});

describe('checkAnswerSupport', () => {
  it('flags not_supported and contradicted sentences, not supported ones', async () => {
    const { llm, structured } = fakeLlm({
      verdicts: [
        { index: 0, verdict: 'supported' },
        { index: 1, verdict: 'contradicted' },
      ],
    });
    const out = await checkAnswerSupport(llm, answer, chunks);
    expect(out.checked).toBe(true);
    expect(out.flagged).toHaveLength(1);
    expect(out.flagged[0]!.reason).toBe('support_check_contradicted');
    expect(structured).toHaveBeenCalledTimes(1);
    expect(structured.mock.calls[0]![0]).toMatchObject({ model: 'fast-model' });
  });

  it('is skipped when the flag is off', async () => {
    flag.on = false;
    const { llm, structured } = fakeLlm({ verdicts: [] });
    const out = await checkAnswerSupport(llm, answer, chunks);
    expect(out).toEqual({ checked: false, flagged: [], verdicts: [] });
    expect(structured).not.toHaveBeenCalled();
  });

  it('does not call the model when no sentence has a citation', async () => {
    const { llm, structured } = fakeLlm({ verdicts: [] });
    const out = await checkAnswerSupport(llm, 'No tags here.', chunks);
    expect(out.checked).toBe(false);
    expect(structured).not.toHaveBeenCalled();
  });

  it('fails open when the model errors', async () => {
    const { llm } = fakeLlm(null, true);
    const out = await checkAnswerSupport(llm, answer, chunks);
    expect(out).toEqual({ checked: false, flagged: [], verdicts: [] });
  });

  it('ignores verdicts for indexes that do not exist', async () => {
    const { llm } = fakeLlm({ verdicts: [{ index: 9, verdict: 'not_supported' }] });
    const out = await checkAnswerSupport(llm, answer, chunks);
    expect(out.flagged).toEqual([]);
  });
});
