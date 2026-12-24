/**
 * Which files change what users are told, and a hash of each (Plan 35 WP-16).
 *
 * Contents: `TRIGGER_FILE`, `TRIGGER_SOURCES`, `hashTriggers` and `changedTriggers`.
 *
 * Notes: a change to a prompt, a retrieval or ranking constant, a judge or a default model should be followed by
 * an eval run. The hashes are committed, so such a change fails CI until the author updates the file, which is the
 * moment to run the evals. Line endings are normalised so a checkout setting cannot change a hash. For `env.ts`
 * only the model lines count.
 *
 * Used by: `scripts/eval-triggers.ts`, `src/services/eval/online/triggers.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const TRIGGER_FILE = 'eval-triggers.json';

export const TRIGGER_SOURCES: readonly string[] = [
  'src/env.ts',
  'src/services/chat/answer.ts',
  'src/services/chat/abstention-model.json',
  'src/services/retrieval/types.ts',
  'src/services/retrieval/retriever.ts',
  'src/services/retrieval/fts.ts',
  'src/services/retrieval/fts-query.ts',
  'src/services/retrieval/coverage.ts',
  'src/services/retrieval/rrf.ts',
  'src/services/retrieval/mmr.ts',
  'src/services/retrieval/llm-rerank.ts',
  'src/services/retrieval/synonyms.ts',
  'src/services/recommender/extract-requirements.ts',
  'src/services/recommender/constants.ts',
  'src/services/recommender/match.ts',
  'src/services/scorecard/agent.ts',
  'src/services/ingest/agents/curator.ts',
  'src/services/eval/gold/judge.ts',
  'src/services/eval/answers/answer-judge.ts',
];

const MODEL_LINE = /LLM_[A-Z_]*MODEL\b.*default\(/;

export function hashSource(file: string, text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const relevant = file === 'src/env.ts' ? lines.filter((l) => MODEL_LINE.test(l)) : lines;
  return createHash('sha256').update(relevant.join('\n')).digest('hex').slice(0, 16);
}

export function hashTriggers(root: string): Record<string, string> {
  return Object.fromEntries(
    TRIGGER_SOURCES.map((file) => [
      file,
      hashSource(file, readFileSync(path.join(root, file), 'utf8')),
    ]),
  );
}

export function changedTriggers(root: string): string[] {
  const recorded = JSON.parse(readFileSync(path.join(root, TRIGGER_FILE), 'utf8')) as Record<
    string,
    string
  >;
  const current = hashTriggers(root);
  const files = new Set([...Object.keys(recorded), ...Object.keys(current)]);
  return [...files].filter((file) => recorded[file] !== current[file]).sort();
}
