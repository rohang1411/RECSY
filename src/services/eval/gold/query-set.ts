/**
 * Gold query set: schema, privacy scrubber, deterministic dev/test split and composition checks.
 *
 * Contents: `goldQuerySchema`, `normalizeQuery`, `queryId`, `scrubQuery`, `splitFor` and `checkComposition`.
 *
 * Notes: Plan 35 WP-10 step 1 and decision D8. This module holds rules only. The queries themselves, their
 * labels and the test split are private data and live in the private eval store (`EVAL_PRIVATE_DIR`), never in
 * this public repo. The scrubber is deterministic and conservative: it replaces emails, phone numbers, URLs,
 * handles and long digit runs (order IDs, card numbers) and drops queries that are too short. Scrubbing does
 * not replace manual review of logged queries, which D8 still requires. The split is a hash of the normalized
 * text, so a query always lands in the same split and a near-duplicate with the same normal form cannot
 * straddle dev and test. `DEV_FRACTION` is a design choice (tune on dev, report on test), not a measurement.
 *
 * Used by: the WP-10 query set builder and the leakage check (not yet built).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const TASKS = ['qa', 'extraction', 'recommendation'] as const;
export const ORIGINS = ['log', 'authored'] as const;
export const ANSWERABILITY = ['answerable', 'unanswerable', 'adversarial'] as const;
export const CATEGORIES = [
  'spec-lookup',
  'comparative',
  'multi-constraint',
  'regional',
  'price',
  'multi-turn-edit',
  'other',
] as const;
export const SEGMENTS = ['flagship', 'mid', 'budget', 'any'] as const;

/** Share of queries that go to `dev`; the rest are `test`. */
export const DEV_FRACTION = 0.4;
export const MIN_WORDS = 3;

export const goldQuerySchema = z
  .object({
    id: z.string().regex(/^[0-9a-f]{12}$/),
    text: z.string().min(1).max(1000),
    task: z.enum(TASKS),
    origin: z.enum(ORIGINS),
    category: z.enum(CATEGORIES),
    segment: z.enum(SEGMENTS),
    answerability: z.enum(ANSWERABILITY),
    /** BCP 47 language tag such as `en` or `hi-Latn` for code-mixed text. */
    /** Slugs of the phones the question is about (retrieval is phone-scoped); empty for catalog-wide tasks. */
    phones: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/)).max(4),
    language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/),
    split: z.enum(['dev', 'test']),
  })
  .strict();

export type GoldQuery = z.infer<typeof goldQuerySchema>;

/** The form used to compare queries: Unicode-normalized, lower-cased, spaces collapsed, edge punctuation cut. */
export function normalizeQuery(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
}

function digest(text: string): string {
  return createHash('sha256').update(normalizeQuery(text)).digest('hex');
}

export function queryId(text: string): string {
  return digest(text).slice(0, 12);
}

/** Deterministic split from the hash of the normalized text. */
export function splitFor(text: string): 'dev' | 'test' {
  const bucket = parseInt(digest(text).slice(12, 20), 16) / 0x1_0000_0000;
  return bucket < DEV_FRACTION ? 'dev' : 'test';
}

const PATTERNS: readonly [RegExp, string][] = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/https?:\/\/\S+|www\.\S+/gi, '[url]'],
  [/(?<![\w@])@[A-Za-z0-9_]{3,}/g, '[handle]'],
  // Phone numbers: optional +country code, then 9 to 14 digits with common separators.
  [/(?<!\d)\+?\d[\d\s().-]{7,16}\d(?!\d)/g, '[number]'],
  // Order and tracking IDs: a letter prefix with 6+ digits, or any run of 7+ digits.
  [/\b[A-Za-z]{1,4}[-#]?\d{6,}\b/g, '[id]'],
  [/\b\d{7,}\b/g, '[id]'],
];

export interface ScrubResult {
  readonly text: string;
  readonly redactions: number;
  /** False when the scrubbed text has fewer than `MIN_WORDS` words and should be dropped. */
  readonly keep: boolean;
}

export function scrubQuery(raw: string): ScrubResult {
  let text = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  let redactions = 0;
  for (const [pattern, label] of PATTERNS)
    text = text.replace(pattern, () => {
      redactions += 1;
      return label;
    });
  const words = text.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w) && !/^\[\w+\]$/.test(w));
  return { text, redactions, keep: words.length >= MIN_WORDS };
}

export interface CompositionTargets {
  readonly counts: Readonly<Record<(typeof TASKS)[number], number>>;
  /** Largest share of queries allowed to come from logs (Plan 35: 40%). */
  readonly maxLogShare: number;
  /** Smallest share of unanswerable or adversarial queries among `qa` (Plan 35: 30%). */
  readonly minUnanswerableShare: number;
}

export const PLAN_35_TARGETS: CompositionTargets = {
  counts: { qa: 300, extraction: 150, recommendation: 60 },
  maxLogShare: 0.4,
  minUnanswerableShare: 0.3,
};

/** Returns problems with a query set; an empty list means every checked rule holds. */
export function checkComposition(
  queries: readonly GoldQuery[],
  targets: CompositionTargets = PLAN_35_TARGETS,
): string[] {
  const problems: string[] = [];
  const seen = new Map<string, GoldQuery>();
  for (const q of queries) {
    const parsed = goldQuerySchema.safeParse(q);
    if (!parsed.success) {
      problems.push(`${q.id}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
      continue;
    }
    if (q.id !== queryId(q.text)) problems.push(`${q.id}: id does not match the text`);
    if (q.split !== splitFor(q.text)) problems.push(`${q.id}: split does not match the hash rule`);
    if (q.origin === 'log' && !scrubQuery(q.text).keep) problems.push(`${q.id}: too short`);
    if (q.origin === 'log' && scrubQuery(q.text).redactions > 0)
      problems.push(`${q.id}: logged query still holds personal data`);
    const key = normalizeQuery(q.text);
    const prior = seen.get(key);
    if (prior) problems.push(`${q.id}: duplicate of ${prior.id}`);
    else seen.set(key, q);
  }
  for (const task of TASKS) {
    const n = queries.filter((q) => q.task === task).length;
    if (n < targets.counts[task]) problems.push(`${task}: ${n} of ${targets.counts[task]} queries`);
  }
  const logShare =
    queries.length === 0 ? 0 : queries.filter((q) => q.origin === 'log').length / queries.length;
  if (logShare > targets.maxLogShare)
    problems.push(`log share ${logShare.toFixed(2)} is above ${targets.maxLogShare}`);
  const qa = queries.filter((q) => q.task === 'qa');
  const hard = qa.filter((q) => q.answerability !== 'answerable').length;
  if (qa.length > 0 && hard / qa.length < targets.minUnanswerableShare)
    problems.push(
      `unanswerable or adversarial share ${(hard / qa.length).toFixed(2)} is below ${targets.minUnanswerableShare}`,
    );
  return problems;
}
