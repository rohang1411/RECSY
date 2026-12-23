/**
 * The public split of the phone Q&A benchmark, "RECSY-PhoneQA v1" (Plan 35 WP-42).
 *
 * Contents: `buildPublicBenchmark`, `benchmarkReadme` and `DEFAULT_EXCERPT_WORDS`.
 *
 * Notes: only `dev` questions written for the benchmark are published: the `test` split stays private, and
 * questions taken from real users' logs are never published. Passages are third-party text, so each is a short
 * excerpt with a link to its source; Reddit passages carry the link only. A passage whose source link is unknown
 * is left out with its labels, because it could not be attributed. Nuggets are not part of v1.
 *
 * Used by: `scripts/eval-gold.ts` (publish command).
 */
import type { Qrel } from './dataset';
import type { PoolEntry } from './pooling';
import { scrubQuery, type GoldQuery } from './query-set';

export const DEFAULT_EXCERPT_WORDS = 40;

export interface BenchmarkSource {
  readonly url: string;
  readonly type: 'youtube' | 'reddit' | 'article' | 'gsmarena';
}

export interface BenchmarkPassage {
  readonly key: string;
  readonly url: string;
  readonly sourceType: BenchmarkSource['type'];
  readonly excerpt?: string;
}

export interface PublicBenchmark {
  readonly queries: readonly Omit<GoldQuery, 'split' | 'origin'>[];
  readonly passages: readonly BenchmarkPassage[];
  readonly qrels: readonly Qrel[];
  /** Counts of what was held back, by reason. */
  readonly withheld: {
    readonly testQueries: number;
    readonly loggedQueries: number;
    readonly unattributablePassages: number;
  };
}

function excerpt(text: string, words: number): string {
  const all = scrubQuery(text).text.split(' ').filter(Boolean);
  return all.length <= words ? all.join(' ') : `${all.slice(0, words).join(' ')} …`;
}

export function buildPublicBenchmark(input: {
  readonly queries: readonly GoldQuery[];
  readonly pool: readonly PoolEntry[];
  readonly qrels: readonly Qrel[];
  readonly sources: ReadonlyMap<string, BenchmarkSource>;
  readonly excerptWords?: number;
}): PublicBenchmark {
  const words = input.excerptWords ?? DEFAULT_EXCERPT_WORDS;
  const dev = input.queries.filter((q) => q.split === 'dev' && q.origin === 'authored');
  const ids = new Set(dev.map((q) => q.id));

  const passages = new Map<string, BenchmarkPassage>();
  const unattributable = new Set<string>();
  for (const entry of input.pool) {
    if (!ids.has(entry.queryId) || passages.has(entry.key)) continue;
    const source = input.sources.get(entry.sourceId);
    if (!source || !/^https?:\/\//.test(source.url)) {
      unattributable.add(entry.key);
      continue;
    }
    passages.set(entry.key, {
      key: entry.key,
      url: source.url,
      sourceType: source.type,
      ...(source.type === 'reddit' || words <= 0 ? {} : { excerpt: excerpt(entry.text, words) }),
    });
  }

  return {
    queries: dev.map(({ split: _split, origin: _origin, ...query }) => query),
    passages: [...passages.values()].sort((a, b) => a.key.localeCompare(b.key)),
    qrels: input.qrels.filter((q) => ids.has(q.queryId) && passages.has(q.key)),
    withheld: {
      testQueries: input.queries.filter((q) => q.split === 'test').length,
      loggedQueries: input.queries.filter((q) => q.split === 'dev' && q.origin === 'log').length,
      unattributablePassages: unattributable.size,
    },
  };
}

export function benchmarkReadme(benchmark: PublicBenchmark): string {
  const human = benchmark.qrels.filter((q) => q.source === 'human').length;
  return `<!-- not-a-metric:file -->
# RECSY-PhoneQA v1 (dev split)

Questions about smartphones with graded passage relevance, for testing retrieval and grounded answering.

- \`queries.jsonl\`: ${benchmark.queries.length} questions, each with its task, category and the phones it is about.
- \`passages.jsonl\`: ${benchmark.passages.length} passages: a key, the source link and, where allowed, a short excerpt.
- \`qrels.jsonl\`: ${benchmark.qrels.length} labels, graded 0 to 3. \`source\` says who graded: ${human} by a person, the rest by
  language-model judges. Judge labels are not ground truth; filter on \`source\` if that matters.

The questions were written for this benchmark; none comes from a user's log. The test split is private.

Excerpts remain the property of their authors and are included for research with a link to the original. No
licence has been chosen for this benchmark yet.
`;
}
