/**
 * Tests for the /api/ask load measurement (Plan 35 WP-32).
 *
 * Contents: stream timing, 429 handling, percentile arithmetic, SLO verdicts including "unmeasurable".
 * Used by: vitest.
 */
import { describe, expect, it } from 'vitest';
import {
  evaluateSlo,
  parseServerTiming,
  percentile,
  readAskStream,
  summarizeLoad,
  type LoadSample,
  type Slo,
} from './ask-load';

const slo: Slo = { ttftP95Ms: 2500, errorRate: 0.01, minSuccesses: 5, maxRateLimitedShare: 0.1 };

async function* chunks(parts: Array<[string, number]>) {
  for (const [text, atMs] of parts) yield { text, atMs };
}

function ok(ttftMs: number, totalMs = ttftMs + 500, extra: Partial<LoadSample> = {}): LoadSample {
  return { status: 200, ttftMs, totalMs, completed: true, streamError: false, ...extra };
}

describe('readAskStream', () => {
  it('reports the first delta and the done event, across split lines', async () => {
    const result = await readAskStream(
      chunks([
        ['{"type":"status","stage":"retrieving"}\n{"type":"del', 100],
        ['ta","text":"Hi"}\n', 700],
        ['{"type":"delta","text":" there"}\n{"type":"done"}\n', 1500],
      ]),
    );
    expect(result).toEqual({ ttftMs: 700, totalMs: 1500, completed: true, streamError: false });
  });

  it('flags a stream with an error event or no done event', async () => {
    const errored = await readAskStream(chunks([['{"type":"error","message":"x"}\n', 50]]));
    expect(errored).toMatchObject({ streamError: true, completed: false, ttftMs: null });
    const cut = await readAskStream(chunks([['{"type":"delta","text":"a"}\n', 10]]));
    expect(cut).toMatchObject({ completed: false, ttftMs: 10, totalMs: null });
  });
});

describe('summarizeLoad', () => {
  it('counts 429 apart and leaves it out of the error rate', () => {
    const samples = [
      ...Array.from({ length: 8 }, (_, i) => ok(1000 + i)),
      { status: 429, ttftMs: null, totalMs: null, completed: false, streamError: false },
      { status: 500, ttftMs: null, totalMs: null, completed: false, streamError: false },
    ];
    const s = summarizeLoad(samples);
    expect(s).toMatchObject({ requests: 10, succeeded: 8, rateLimited: 1, failed: 1 });
    expect(s.errorRate).toBeCloseTo(1 / 9);
  });

  it('treats an incomplete stream with status 200 as a failure', () => {
    const s = summarizeLoad([
      ok(100),
      { status: 200, ttftMs: 50, totalMs: null, completed: false, streamError: false },
    ]);
    expect(s).toMatchObject({ succeeded: 1, failed: 1 });
  });

  it('ranks stages by p95 and ignores failed requests', () => {
    const s = summarizeLoad([
      ok(100, 200, { stages: { db: 10, llm: 900 } }),
      ok(100, 200, { stages: { db: 30, llm: 700 } }),
    ]);
    expect(s.stageP95Ms.map((x) => x.stage)).toEqual(['llm', 'db']);
  });
});

describe('evaluateSlo', () => {
  const many = (ttft: number) => Array.from({ length: 10 }, () => ok(ttft));

  it('passes when measured and within limits', () => {
    expect(evaluateSlo(summarizeLoad(many(1200)), slo).verdict).toBe('pass');
  });

  it('fails on a slow first token and says by how much', () => {
    const v = evaluateSlo(summarizeLoad(many(3000)), slo);
    expect(v.verdict).toBe('fail');
    expect(v.reasons[0]).toContain('3000');
  });

  it('is unmeasurable, not a pass, with too few successes or too many rate limits', () => {
    expect(evaluateSlo(summarizeLoad([ok(100)]), slo).verdict).toBe('unmeasurable');
    const limited: LoadSample[] = [
      ...many(100),
      ...Array.from({ length: 5 }, () => ({
        status: 429,
        ttftMs: null,
        totalMs: null,
        completed: false,
        streamError: false,
      })),
    ];
    expect(evaluateSlo(summarizeLoad(limited), slo).verdict).toBe('unmeasurable');
  });
});

describe('percentile and parseServerTiming', () => {
  it('uses nearest rank', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(percentile([1, 2, 3, 4], 0.95)).toBe(4);
  });

  it('reads Server-Timing durations', () => {
    expect(parseServerTiming('db;dur=12.5, llm;dur=900;desc="x"')).toEqual({ db: 12.5, llm: 900 });
    expect(parseServerTiming(null)).toEqual({});
  });
});
