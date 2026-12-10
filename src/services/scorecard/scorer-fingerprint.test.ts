/**
 * Tests for the scorer part of the scorecard staleness fingerprint.
 *
 * Contents: `combineFingerprint` behaviour and the prompt hash.
 *
 * Notes: Plan 35 WP-25. Pure: no database, no model call.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { buildExtractionMessages, hashMessages, scorecardPromptHash } from './agent';
import { combineFingerprint } from './staleness';

const scorer = { model: 'model-a', promptHash: 'hash-a' };

describe('combineFingerprint', () => {
  it('is stable for the same chunks, model and prompt', () => {
    expect(combineFingerprint('abc', scorer)).toBe(combineFingerprint('abc', { ...scorer }));
  });

  it('changes when the model changes', () => {
    expect(combineFingerprint('abc', scorer)).not.toBe(
      combineFingerprint('abc', { ...scorer, model: 'model-b' }),
    );
  });

  it('changes when the prompt hash changes', () => {
    expect(combineFingerprint('abc', scorer)).not.toBe(
      combineFingerprint('abc', { ...scorer, promptHash: 'hash-b' }),
    );
  });

  it('changes when the chunks change', () => {
    expect(combineFingerprint('abc', scorer)).not.toBe(combineFingerprint('abd', scorer));
  });

  it('keeps an empty corpus fingerprint empty', () => {
    expect(combineFingerprint('', scorer)).toBe('');
  });
});

describe('scorecardPromptHash', () => {
  it('is a stable 16-character hex string', () => {
    expect(scorecardPromptHash()).toMatch(/^[0-9a-f]{16}$/);
    expect(scorecardPromptHash()).toBe(scorecardPromptHash());
  });

  it('depends on the rendered messages, so an edited prompt gets another hash', () => {
    const input = {
      brand: 'B',
      model: 'M',
      aspectDescription: 'D',
      aspectKey: 'camera',
      chunks: [],
    };
    const original = buildExtractionMessages(input);
    expect(hashMessages(original)).toBe(hashMessages(buildExtractionMessages(input)));
    const edited = original.map((m, i) =>
      i === 0 ? { ...m, content: `${m.content} Prefer recent evidence.` } : m,
    );
    expect(hashMessages(edited)).not.toBe(hashMessages(original));
    // The production hash is computed from this same builder.
    expect(original[0]!.content).toContain('METHODOLOGY RULES');
  });
});
