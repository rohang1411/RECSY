import { describe, expect, it } from 'vitest';
import {
  checkAnswerConsistency,
  checkSentenceConsistency,
  looksEnglish,
} from './consistency-check';

describe('Numeric consistency check (WP-06, renamed in Plan 35 WP-23)', () => {
  const validChunkId = '11111111-1111-1111-1111-111111111111';
  const validChunkText =
    'The battery capacity is 5000 mAh and supports 65W fast charging, lasting over 14 hours in our battery tests.';

  it('classifies factually aligned sentence with matching numbers as ENTAILMENT', () => {
    const sentence = `The phone has a 5000 mAh battery with 65W charging [c:${validChunkId}].`;
    const res = checkSentenceConsistency(sentence, validChunkText);
    expect(res.classification).toBe('CONSISTENT');
    expect(res.score).toBeGreaterThan(0.6);
  });

  it('classifies sentence with contradictory numbers as CONTRADICTION', () => {
    const sentence = `The phone supports 200W charging [c:${validChunkId}].`;
    const res = checkSentenceConsistency(sentence, validChunkText);
    expect(res.classification).toBe('CONFLICT');
    expect(res.reason).toContain('numerical_mismatch');
  });

  it('does not accept "99" as supported by a source that only says "999"', () => {
    const res = checkSentenceConsistency(
      `The display reaches 99 nits peak brightness [c:${validChunkId}].`,
      'The display reaches 999 nits peak brightness in our tests.',
    );
    expect(res.classification).toBe('CONFLICT');
    expect(res.reason).toContain('numerical_mismatch');
  });

  it('accepts "5,000 mAh" when the source writes "5000mAh"', () => {
    const res = checkSentenceConsistency(
      `The battery capacity is 5,000 mAh [c:${validChunkId}].`,
      'The battery capacity is 5000mAh and lasts long in our tests.',
    );
    expect(res.classification).toBe('CONSISTENT');
  });

  it('strips phantom citations and unentailed assertions from generated text', () => {
    const fakeChunkId = '99999999-9999-9999-9999-999999999999';
    const text = `The battery is 5000 mAh [c:${validChunkId}]. The camera has 100x zoom [c:${fakeChunkId}].`;

    const result = checkAnswerConsistency(text, [{ chunkId: validChunkId, text: validChunkText }]);

    expect(result.supportedClaims).toBe(1);
    expect(result.unsupportedClaims).toBe(1);
    expect(result.verifiedText).toContain(`[c:${validChunkId}]`);
    expect(result.verifiedText).not.toContain(`[c:${fakeChunkId}]`);
  });

  it('returns perfect entailment score when no citations are present', () => {
    const text = 'This phone is available in black, silver, and gold.';
    const result = checkAnswerConsistency(text, []);
    expect(result.entailmentScore).toBe(1.0);
    expect(result.unsupportedClaims).toBe(0);
  });
});

describe('Sentences that cite more than one source', () => {
  const camera = '22222222-2222-2222-2222-222222222222';
  const charging = '33333333-3333-3333-3333-333333333333';
  const unrelated = '44444444-4444-4444-4444-444444444444';
  const chunks = [
    { chunkId: camera, text: 'The telephoto camera is a 12MP sensor with 5x optical zoom.' },
    { chunkId: charging, text: 'Wired charging reaches 45W with the adapter sold separately.' },
    { chunkId: unrelated, text: 'Our reviewer enjoyed the colour options and the box design.' },
  ];

  it('checks the numbers against all cited sources together', () => {
    const text = `The telephoto camera has 5x optical zoom and wired charging reaches 45W [c:${camera}][c:${charging}].`;

    const result = checkAnswerConsistency(text, chunks);

    expect(result.flaggedSentences).toEqual([]);
    expect(result.supportedClaims).toBe(2);
    expect(result.unsupportedClaims).toBe(0);
    expect(result.verifiedText).toBe(text);
  });

  it('still flags a number that none of the cited sources has', () => {
    const text = `The telephoto camera has 10x optical zoom and wired charging reaches 45W [c:${camera}][c:${charging}].`;

    const result = checkAnswerConsistency(text, chunks);

    expect(result.flaggedSentences).toHaveLength(1);
    expect(result.flaggedSentences[0]!.reason).toContain('10x');
  });

  it('does not borrow a number from a retrieved source the sentence does not cite', () => {
    const text = `Wired charging reaches 45W [c:${camera}].`;

    const result = checkAnswerConsistency(text, chunks);

    expect(result.flaggedSentences).toHaveLength(1);
  });

  it('drops a citation unrelated to a sentence that the other source supports, without flagging it', () => {
    const text = `Wired charging reaches 45W with the adapter sold separately [c:${charging}][c:${unrelated}].`;

    const result = checkAnswerConsistency(text, chunks);

    expect(result.flaggedSentences).toEqual([]);
    expect(result.unsupportedClaims).toBe(1);
    expect(result.verifiedText).toContain(`[c:${charging}]`);
    expect(result.verifiedText).not.toContain(`[c:${unrelated}]`);
  });
});

describe('answers in another language than the sources', () => {
  const id = '11111111-1111-1111-1111-111111111111';
  const chunks = [
    { chunkId: id, text: 'The 6.7 inch screen is bright and the 5000 mAh battery lasts all day.' },
  ];
  const spanish = (claim: string) =>
    `${claim} [c:${id}]. Los usuarios dicen que dura todo el dia sin problemas.`;

  it('keeps the citation when the numbers agree, though no word does', () => {
    const answer = spanish('La pantalla de 6,7 pulgadas es brillante y la bateria de 5.000 mAh');
    const result = checkAnswerConsistency(answer, chunks);

    expect(result.flaggedSentences).toEqual([]);
    expect(result.verifiedText).toContain(`[c:${id}]`);
  });

  it('still flags a number the source does not have', () => {
    const result = checkAnswerConsistency(
      spanish('La bateria de este telefono tiene una capacidad de 7000 mAh'),
      chunks,
    );

    expect(result.flaggedSentences).toHaveLength(1);
    expect(result.verifiedText).not.toContain(`[c:${id}]`);
  });

  it('judges a non-Latin answer by its numbers too', () => {
    const result = checkAnswerConsistency(
      `इस फोन की बैटरी 5000 mAh की है और वह पूरा दिन आराम से चलती है [c:${id}].`,
      chunks,
    );

    expect(result.flaggedSentences).toEqual([]);
  });

  it('keeps comparing words for an English answer', () => {
    const answer = `The speakers of this phone are loud and the haptics are very good [c:${id}].`;

    expect(looksEnglish(answer)).toBe(true);
    expect(checkAnswerConsistency(answer, chunks).flaggedSentences).toHaveLength(1);
  });

  it('reads Indian digit grouping as one number', () => {
    const rupees = [{ chunkId: id, text: 'It costs Rs 129999 in India at launch.' }];
    const answer = `The launch price of the phone in India is ₹1,29,999 [c:${id}].`;

    expect(checkAnswerConsistency(answer, rupees).flaggedSentences).toEqual([]);
  });
});
