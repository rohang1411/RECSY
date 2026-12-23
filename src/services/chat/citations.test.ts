/**
 * Unit tests for citation extraction and validation (`citations.ts`).
 *
 * Tests cover: extracting UUIDs from inline `[c:<uuid>]` tags,
 * resolving citations against retrieved chunks, stripping orphaned
 * tags, and the full validation pipeline (no hallucinated sources
 * survive).
 *
 * All tests are pure — no network, DB, or LLM calls.
 */
import { describe, expect, it } from 'vitest';

import type { RetrievedChunk } from '@/services/retrieval/types';

import { extractCitationIds, resolveCitations, validateCitationTags } from './citations';

const sampleId = '550e8400-e29b-41d4-a716-446655440000';

function stubChunk(id: string): RetrievedChunk {
  return {
    chunkId: id,
    sourceId: 's1',
    text: 'hello',
    score: 1,
    source: {
      id: 's1',
      url: 'https://example.com/a',
      title: 'Source A',
      type: 'article',
      author: null,
      channel: null,
      publishedAt: null,
    },
  };
}

describe('citations', () => {
  it('extracts uuid tags with case-insensitive c', () => {
    const text = `Hello [c:${sampleId}] and [C:${sampleId}]`;
    const ids = extractCitationIds(text);
    expect(ids).toEqual([sampleId, sampleId]);
  });

  it('validateCitationTags rejects unknown ids', () => {
    const allowed = new Set([sampleId]);
    const bad = validateCitationTags(
      `x [c:${sampleId}] [c:00000000-0000-0000-0000-000000000001]`,
      allowed,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.invalid).toContain('00000000-0000-0000-0000-000000000001');
  });

  it('resolveCitations preserves first-appearance order and dedupes', () => {
    const b = '00000000-0000-0000-0000-000000000002';
    const chunks = [stubChunk(sampleId), stubChunk(b)];
    const text = `[c:${b}] then [c:${sampleId}] repeat [c:${b}]`;
    const resolved = resolveCitations(text, chunks);
    expect(resolved.map((c) => c.chunkId)).toEqual([b, sampleId]);
  });

  it('neutralizes non-http(s) protocols in sourceUrl', () => {
    const maliciousChunk: RetrievedChunk = {
      chunkId: sampleId,
      sourceId: 's1',
      text: 'hello',
      score: 1,
      source: {
        id: 's1',
        url: 'javascript:alert(document.cookie)',
        title: 'Exploit',
        type: 'article',
        author: null,
        channel: null,
        publishedAt: null,
      },
    };
    const resolved = resolveCitations(`[c:${sampleId}]`, [maliciousChunk]);
    expect(resolved[0]?.sourceUrl).toBe('#');
  });

  it('attaches excerpt, author, channel, and score to resolved citation', () => {
    const chunk: RetrievedChunk = {
      chunkId: sampleId,
      sourceId: 's1',
      text: 'The 5x periscope telephoto camera provides incredible clarity in dim lighting conditions.',
      score: 0.94,
      source: {
        id: 's1',
        url: 'https://youtube.com/watch?v=xyz',
        title: 'Review Video',
        type: 'youtube',
        author: 'Marques Brownlee',
        channel: 'MKBHD',
        publishedAt: null,
      },
      startTs: 245,
    };
    const resolved = resolveCitations(`[c:${sampleId}]`, [chunk]);
    expect(resolved[0]?.excerpt).toContain('5x periscope telephoto');
    expect(resolved[0]?.author).toBe('Marques Brownlee');
    expect(resolved[0]?.channel).toBe('MKBHD');
    expect(resolved[0]?.score).toBe(0.94);
    expect(resolved[0]?.startTs).toBe(245);
  });

  it('marks a citation sponsored only when the chunk metadata says so', () => {
    const b = '00000000-0000-0000-0000-000000000002';
    const paid = { ...stubChunk(sampleId), metadata: { sponsored: true } };
    const plain = { ...stubChunk(b), metadata: { affiliate: true } };
    const resolved = resolveCitations(`[c:${sampleId}] [c:${b}]`, [paid, plain]);
    expect(resolved[0]?.sponsored).toBe(true);
    expect(resolved[1]?.sponsored).toBeUndefined();
  });

  it('carries the publication date only when the source has one', () => {
    const b = '00000000-0000-0000-0000-000000000002';
    const dated = stubChunk(sampleId);
    const chunks = [
      { ...dated, source: { ...dated.source, publishedAt: new Date('2025-03-04T00:00:00Z') } },
      stubChunk(b),
    ];
    const resolved = resolveCitations(`[c:${sampleId}] [c:${b}]`, chunks);
    expect(resolved[0]?.publishedAt).toBe('2025-03-04T00:00:00.000Z');
    expect(resolved[1]?.publishedAt).toBeUndefined();
  });
});
