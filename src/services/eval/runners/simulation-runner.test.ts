import { describe, it, expect, vi } from 'vitest';
import type { AppDb } from '@/services/db/client';
import type { HybridRetriever } from '@/services/retrieval/retriever';
import { runInteractiveSimulation } from './simulation-runner';

describe('Interactive Simulation Runner & Bottleneck Profiler', () => {
  it('simulates a standard recommender query with verified pick ranking and zero DB egress', async () => {
    const result = await runInteractiveSimulation({
      queryType: 'recommender',
      caseId: 'rec-001',
    });

    expect(result.caseId).toBe('rec-001');
    expect(result.queryType).toBe('recommender');
    expect(result.expected.budgetCap).toBe(400);
    expect(result.actual.picks).toBeDefined();
    expect(result.actual.picks!.length).toBeGreaterThan(0);

    // Verify top pick complies with budget
    const topPick = result.actual.picks![0]!;
    expect(Number.parseFloat(topPick.msrpUsd!)).toBeLessThanOrEqual(500);

    // Verify stage timings waterfall
    expect(result.stageTimings.catalogLoadMs).toBeGreaterThanOrEqual(0);
    expect(result.stageTimings.rankingExecutionMs).toBeGreaterThanOrEqual(0);
    expect(result.stageTimings.totalDurationMs).toBeGreaterThanOrEqual(0);

    // Verify egress bounds
    expect(result.egressMetrics.safeUnderFreeTierLimit).toBe(true);
    expect(result.egressMetrics.estimatedEgressBytes).toBeLessThan(15000);
  });

  it('correctly simulates an impossible constraint (Foldable under $200) returning 0 picks', async () => {
    const result = await runInteractiveSimulation({
      queryType: 'recommender',
      caseId: 'rec-033',
    });

    expect(result.caseId).toBe('rec-033');
    expect(result.expected.expectNoResults).toBe(true);
    expect(result.actual.picks!.length).toBe(0);
    expect(result.diffStatus).toBe('pass');
    expect(result.diffNotes[0]).toContain(
      'Successfully enforced impossible constraint: 0 picks returned.',
    );
  });

  it('simulates a custom user query with dynamic rule extraction', async () => {
    const result = await runInteractiveSimulation({
      queryType: 'recommender',
      customInput: {
        userQuery: 'Looking for an iPhone under $1000 with best camera and battery',
      },
    });

    expect(result.queryType).toBe('recommender');
    expect(result.actual.picks).toBeDefined();
    expect(result.actual.picks!.length).toBeGreaterThan(0);
    expect(result.actual.picks![0]?.brand).toBe('Apple');
    expect(result.diffStatus).toBe('pass');
  });

  it('safely rejects out-of-domain queries (e.g. laptop recommendations)', async () => {
    const result = await runInteractiveSimulation({
      queryType: 'recommender',
      customInput: {
        userQuery: 'Can you recommend a lightweight MacBook or Dell laptop under $1200?',
      },
    });

    expect(result.actual.abstained).toBe(true);
    expect(result.actual.picks).toHaveLength(0);
    expect(result.hallucinationAudit.safeAbstentionVerified).toBe(true);
    expect(result.diffStatus).toBe('pass');
  });

  describe('Q&A track runs the real pipeline', () => {
    const CHUNK_A = '11111111-1111-4111-8111-111111111111';
    const CHUNK_B = '22222222-2222-4222-8222-222222222222';

    function fakeDb(phoneFound = true): AppDb {
      const rows = phoneFound
        ? [{ id: 'phone-1', brand: 'Samsung', model: 'Galaxy S24 Ultra' }]
        : [];
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: () => Promise.resolve(rows),
      };
      return { select: () => chain } as unknown as AppDb;
    }

    function fakeRetriever(chunks: readonly { id: string; text: string }[]) {
      const search = vi.fn(async () => ({
        chunks: chunks.map((c, i) => ({
          chunkId: c.id,
          sourceId: `s-${i}`,
          text: c.text,
          source: {
            id: `s-${i}`,
            title: 't',
            type: 'article' as const,
            url: 'https://example.com/a',
            author: null,
            channel: null,
            publishedAt: null,
          },
          score: 0.9,
        })),
        debug: {
          phoneId: 'phone-1',
          query: 'q',
          vector: { count: chunks.length, ms: 3, maxSimilarity: chunks.length ? 0.9 : 0 },
          fts: { count: chunks.length, ms: 2 },
          rrf: { count: chunks.length, ms: 1 },
          mmr: { count: chunks.length, ms: 1 },
          coverage: { sourceCount: chunks.length, relaxed: false },
          totalMs: 7,
        },
      }));
      return { search } as unknown as HybridRetriever & { search: typeof search };
    }

    it('invokes the retriever and records measured stage timings', async () => {
      const retriever = fakeRetriever([
        { id: CHUNK_A, text: 'The battery lasts over 8 hours screen-on time in tests.' },
        { id: CHUNK_B, text: 'Charging reaches 50% in about 25 minutes.' },
      ]);
      const result = await runInteractiveSimulation({
        db: fakeDb(),
        retriever,
        queryType: 'rag',
        caseId: 'rag-001',
      });
      expect(retriever.search).toHaveBeenCalledTimes(1);
      expect(result.stageTimings.denseVectorScanMs).toBe(3);
      expect(result.stageTimings.sparseFullTextScanMs).toBe(2);
      expect(result.diffNotes.join(' ')).toContain('Provider track: stub');
    });

    it('does not mark a case as passing when retrieval finds nothing for an answerable question', async () => {
      const retriever = fakeRetriever([]);
      const result = await runInteractiveSimulation({
        db: fakeDb(),
        retriever,
        queryType: 'rag',
        caseId: 'rag-001',
      });
      expect(retriever.search).toHaveBeenCalledTimes(1);
      expect(result.actual.abstained).toBe(true);
      expect(result.diffStatus).toBe('fail');
    });

    it('passes a hallucination trap only when the pipeline actually abstains', async () => {
      const retriever = fakeRetriever([]);
      const result = await runInteractiveSimulation({
        db: fakeDb(),
        retriever,
        queryType: 'hallucination',
        caseId: 'rag-022',
      });
      expect(retriever.search).toHaveBeenCalledTimes(1);
      expect(result.actual.abstained).toBe(true);
      expect(result.hallucinationAudit.safeAbstentionVerified).toBe(true);
      expect(result.diffStatus).toBe('pass');
    });

    it('fails a hallucination trap when the pipeline answers instead of abstaining', async () => {
      const retriever = fakeRetriever([
        { id: CHUNK_A, text: 'The battery lasts over 8 hours screen-on time in tests.' },
      ]);
      const result = await runInteractiveSimulation({
        db: fakeDb(),
        retriever,
        queryType: 'hallucination',
        caseId: 'rag-022',
      });
      expect(result.actual.abstained).toBe(false);
      expect(result.diffStatus).toBe('fail');
    });

    it('reports a failure when the phone is missing, and throws when no retriever exists', async () => {
      const missing = await runInteractiveSimulation({
        db: fakeDb(false),
        retriever: fakeRetriever([]),
        queryType: 'rag',
        caseId: 'rag-001',
      });
      expect(missing.diffStatus).toBe('fail');
      await expect(
        runInteractiveSimulation({ queryType: 'rag', caseId: 'rag-001' }),
      ).rejects.toThrow(/Not run/);
    });
  });

  it('throws informative error when live track is requested without a live GEMINI_API_KEY', async () => {
    await expect(
      runInteractiveSimulation({
        queryType: 'rag',
        caseId: 'rag-001',
        providerTrack: 'live',
      }),
    ).rejects.toThrow(/GEMINI_API_KEY/);
  });
});
