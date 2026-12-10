/**
 * Tests for the salient-term FTS query builder.
 *
 * Contents: term selection, phone-token removal, spec prefix matching, synonym group, safety of the output.
 *
 * Notes: Plan 35 WP-21. Pure string tests; the SQL itself is covered by the database integration tests.
 *
 * Used by: `pnpm vitest run src/services/retrieval`.
 */
import { describe, expect, it } from 'vitest';

import { buildFtsQuery } from './fts-query';

describe('buildFtsQuery', () => {
  it('drops question words, stop words and the phone brand and model tokens', () => {
    const q = buildFtsQuery('How good is the battery life of the Pixel 9 Pro?', [
      'google',
      'pixel',
      '9',
      'pro',
    ]);
    expect(q.terms).toEqual(['battery', 'life']);
    expect(q.main).toBe('battery | life');
  });

  it('puts spec-like tokens first and gives them prefix matching', () => {
    const q = buildFtsQuery('does it do 120hz and ip68 water resistance', []);
    expect(q.terms.slice(0, 2).sort()).toEqual(['120hz', 'ip68']);
    expect(q.main).toContain('120hz:*');
    expect(q.main).toContain('ip68:*');
    expect(q.main).toContain('resistance');
  });

  it('keeps at most six terms and joins them with OR', () => {
    const q = buildFtsQuery('alpha bravo charlie delta echo foxtrot golf hotel india', []);
    expect(q.terms).toHaveLength(6);
    expect(q.main.split(' | ')).toHaveLength(6);
  });

  it('returns synonyms as a separate group, with phrases as adjacency queries', () => {
    const q = buildFtsQuery('pwm flicker complaints', []);
    expect(q.synonyms).toContain('(eye <-> strain)');
    expect(q.terms).toContain('pwm');
    expect(q.synonyms).not.toMatch(/\bflicker\b(?! )/);
  });

  it('returns nothing usable for a question made only of filler', () => {
    const q = buildFtsQuery('what is the best one?', []);
    expect(q.main).toBe('');
    expect(q.terms).toEqual([]);
  });

  it('only ever emits letters, digits and tsquery operators', () => {
    const q = buildFtsQuery(`robert'); DROP TABLE chunks; -- & ! ( ) <-> :* \\ camera`, []);
    expect(`${q.main} ${q.synonyms}`).toMatch(/^[a-z0-9 |:*()<>-]*$/);
    expect(q.terms).toContain('camera');
  });

  it('deduplicates repeated words', () => {
    expect(buildFtsQuery('camera camera Camera', []).terms).toEqual(['camera']);
  });
});
