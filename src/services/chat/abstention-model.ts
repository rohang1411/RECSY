/**
 * Calibrated abstention model: features, the stored coefficient file, and the runtime scorer.
 *
 * Contents: `ABSTAIN_FEATURES`, `abstentionFeatures`, `legacyAbstains`, `scoreWithModel`, `loadAbstentionModel`,
 * `abstentionModel` and the `RetrievalSignals` and `AbstentionModelFile` types.
 *
 * Notes: Plan 35 WP-22. The model is fitted offline by `pnpm eval:tuning abstain fit` and written to
 * `abstention-model.json` together with the run record ID that justifies it. Until a fitted file with a run ID is
 * checked in, `abstentionModel` is null and the gate keeps the earlier rule (max vector similarity below 0.72 and
 * no FTS hit). The same `abstentionFeatures` function builds training rows and production inputs, so they cannot
 * drift apart.
 *
 * Used by: `src/services/chat/crag-gate.ts`, `src/services/eval/tuning/abstention.ts`.
 */
import { z } from 'zod';

import rawModel from './abstention-model.json';

export const ABSTAIN_FEATURES = [
  'maxSimilarity',
  'similarityMargin',
  'ftsTopRank',
  'ftsHit',
  'chunkCount',
] as const;

export interface RetrievalSignals {
  readonly vectorMax?: number;
  readonly vectorThird?: number;
  readonly ftsCount: number;
  readonly ftsTopRank?: number;
  readonly chunkCount: number;
}

/** Feature vector in `ABSTAIN_FEATURES` order. */
export function abstentionFeatures(s: RetrievalSignals): number[] {
  const max = s.vectorMax ?? 0;
  const third = s.vectorThird ?? 0;
  return [max, max - third, Math.min(s.ftsTopRank ?? 0, 1), s.ftsCount > 0 ? 1 : 0, s.chunkCount];
}

export const LEGACY_SIMILARITY_THRESHOLD = 0.72;

/** The rule used before the calibrated model: abstain when similarity is low and FTS found nothing. */
export function legacyAbstains(s: RetrievalSignals): boolean {
  if (s.chunkCount === 0) return true;
  return (s.vectorMax ?? 0) < LEGACY_SIMILARITY_THRESHOLD && s.ftsCount === 0;
}

const modelFileSchema = z
  .object({
    version: z.literal(1),
    runId: z.string().min(1),
    features: z.array(z.string()),
    weights: z.array(z.number().finite()),
    intercept: z.number().finite(),
    threshold: z.number().min(0).max(1),
    targetFalseAbstain: z.number().min(0).max(1),
  })
  .strict();

export type AbstentionModelFile = z.infer<typeof modelFileSchema>;

/**
 * A usable model, or null. Null for an empty file, a file without a run ID, a malformed file, or one whose
 * features do not match the code (a stale file must never be applied to different features).
 */
export function loadAbstentionModel(raw: unknown): AbstentionModelFile | null {
  const wrapper = z.object({ model: z.unknown() }).safeParse(raw);
  if (!wrapper.success || wrapper.data.model == null) return null;
  const parsed = modelFileSchema.safeParse(wrapper.data.model);
  if (!parsed.success) return null;
  const m = parsed.data;
  if (m.features.join(',') !== ABSTAIN_FEATURES.join(',') || m.weights.length !== m.features.length)
    return null;
  return m;
}

export const abstentionModel: AbstentionModelFile | null = loadAbstentionModel(rawModel);

/** Apply a stored model to retrieval signals. */
export function scoreWithModel(
  file: Pick<AbstentionModelFile, 'weights' | 'intercept' | 'threshold'>,
  s: RetrievalSignals,
): { abstain: boolean; pAnswerable: number } {
  const x = abstentionFeatures(s);
  const z = file.weights.reduce((sum, w, i) => sum + w * (x[i] ?? 0), file.intercept);
  const p = 1 / (1 + Math.exp(-z));
  return { abstain: s.chunkCount === 0 || p < file.threshold, pAnswerable: p };
}
