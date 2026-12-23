/**
 * Tests for how the hybrid retriever is put together from configuration.
 *
 * Contents: flags reach the searches, and an injected provider replaces the default.
 *
 * Notes: the searches and retriever are mocked to capture their arguments.
 *
 * Used by: `pnpm test:retrieval`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getLlm } from '@/services/llm';
import type { LlmProvider } from '@/services/llm/types';

import { createHybridRetriever } from './factory';
import { FtsSearch } from './fts';
import { HybridRetriever } from './retriever';
import { VectorSearch } from './vector';

vi.mock('@/env', () => ({
  env: {
    PGVECTOR_ITERATIVE_SCAN: true,
    RETRIEVAL_FTS_REWRITE: false,
    LLM_EMBEDDING_MODEL: 'embed-model',
  },
}));
vi.mock('@/services/db/client', () => ({ getPostgres: vi.fn(() => 'sql') }));
vi.mock('@/services/llm', () => ({ getLlm: vi.fn(() => 'default-llm') }));
vi.mock('@/services/logger', () => ({ logger: { child: () => ({ child: () => ({}) }) } }));
vi.mock('./fts', () => ({ FtsSearch: vi.fn() }));
vi.mock('./vector', () => ({ VectorSearch: vi.fn() }));
vi.mock('./retriever', () => ({ HybridRetriever: vi.fn() }));

const deps = () => vi.mocked(HybridRetriever).mock.calls[0]![0];

describe('createHybridRetriever', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes the configured flags and embedding model through', () => {
    createHybridRetriever();
    expect(vi.mocked(VectorSearch).mock.calls[0]![1]).toEqual({
      withEmbeddings: false,
      iterativeScan: true,
    });
    expect(vi.mocked(FtsSearch).mock.calls[0]![0]).toMatchObject({ rewrite: false });
    expect(deps()).toMatchObject({ llm: 'default-llm', embeddingModel: 'embed-model' });
  });

  it('uses the provider it is given', () => {
    const llm = {} as LlmProvider;
    createHybridRetriever({ llm });
    expect(deps().llm).toBe(llm);
    expect(getLlm).not.toHaveBeenCalled();
  });
});
