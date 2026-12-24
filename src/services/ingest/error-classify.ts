import { NotFoundError } from '@/lib/errors';

import type { IngestErrorCode } from './types';

/**
 * One line naming an error and what caused it. A database error repeats the statement and every parameter in its
 * message and puts the reason in `cause`, so the statement is dropped: kept, it pushes the reason past the column's
 * length limit, and the run records a failure with no reason.
 */
export function describeIngestError(err: unknown): string {
  const layers: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current != null && !seen.has(current) && layers.length < 5) {
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    layers.push(message.startsWith('Failed query:') ? 'Failed query' : message.slice(0, 500));
    current = current instanceof Error ? current.cause : undefined;
  }
  return layers.join(' <- ');
}

/**
 * Classify an ingestion error into a machine-readable code for retry routing.
 */
export function classifyIngestError(err: unknown): IngestErrorCode {
  if (err instanceof NotFoundError) return 'not_found';

  // The whole chain: a wrapper such as "youtube getInfo failed" says nothing about why.
  const msg = describeIngestError(err);

  if (
    /RESOURCE_EXHAUSTED|exceeded your current quota|quota exceeded|daily request budget reached/i.test(
      msg,
    )
  ) {
    return 'quota_exceeded';
  }
  if (/rate.?limit|429|too many requests/i.test(msg)) return 'rate_limit';
  if (/network|ECONNREFUSED|ETIMEDOUT|fetch failed|socket hang up/i.test(msg)) {
    return 'network_error';
  }
  if (/schema.*validation|validation.*failed|ZodError/i.test(msg)) return 'schema_error';
  if (err instanceof Error && err.name === 'AI_RetryError') return 'quota_exceeded';

  return 'unknown';
}

/**
 * Earliest UTC time a quota-exhausted source should be retried.
 * Returns null for non-quota errors (eligible immediately).
 */
export function computeRetryAfter(code: IngestErrorCode, from: Date = new Date()): Date | null {
  if (code !== 'quota_exceeded') return null;
  return new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1, 0, 5, 0),
  );
}
