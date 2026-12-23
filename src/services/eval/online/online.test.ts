/**
 * Unit tests for the online eval pieces that need no database (Plan 35 WP-16).
 *
 * Contents: anonymized export and drift detection.
 * Notes: hand-built inputs.
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { DRIFT_MIN_SAMPLE, findDrift, type DriftWindow } from './drift';
import { toEvalCandidates } from './export';
import type { ReviewItem } from './review-queue';

const item: ReviewItem = {
  id: 'queue-row-1',
  stratum: 'thumbs_down',
  kind: 'answer',
  phoneSlug: 'acme-one',
  question: 'is the camera good at night, mail me at someone@example.com or +44 7700 900123',
  response: 'private answer text',
  verdict: 'bad',
  tag: 'wrong spec',
};

describe('toEvalCandidates', () => {
  it('scrubs the question and keeps no answer text or ids', () => {
    const [candidate] = toEvalCandidates([item]);
    expect(candidate).toEqual({
      task: 'qa',
      text: 'is the camera good at night, mail me at [email] or [number]',
      phones: ['acme-one'],
      verdict: 'bad',
      tag: 'wrong spec',
      stratum: 'thumbs_down',
    });
    expect(JSON.stringify(candidate)).not.toContain('private answer text');
    expect(JSON.stringify(candidate)).not.toContain('queue-row-1');
  });

  it('drops unreviewed cases and questions with nothing left to test', () => {
    expect(
      toEvalCandidates([
        { ...item, verdict: null },
        { ...item, question: 'a@example.com' },
      ]),
    ).toEqual([]);
  });
});

function window(total: number, part: Partial<DriftWindow> = {}): DriftWindow {
  return { total, abstention: 0, unsupported: 0, thumbsDown: 0, nonLatin: 0, ...part };
}

describe('findDrift', () => {
  const size = DRIFT_MIN_SAMPLE * 2;

  it('names the rates that moved past the limit, in either direction', () => {
    expect(
      findDrift(
        window(size, { abstention: size / 2 }),
        window(size, { abstention: size / 10, nonLatin: size / 2 }),
      ),
    ).toEqual(['abstention', 'nonLatin']);
  });

  it('stays quiet for small changes and for small samples', () => {
    expect(findDrift(window(size, { thumbsDown: size / 10 }), window(size))).toEqual([]);
    expect(findDrift(window(DRIFT_MIN_SAMPLE - 1, { abstention: 40 }), window(size))).toEqual([]);
  });
});
