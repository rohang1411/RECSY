/**
 * The catalog candidates waiting for a person, and skipping one.
 *
 * Contents: `listReviewCandidates`, `skipCandidate`, `ReviewCandidate`.
 *
 * Notes: waiting means active and neither promoted nor skipped. Each candidate carries its recorded quality issues
 * (the blockers) and the claims it would promote. Promotion itself is `promoteCatalogCandidate`.
 *
 * Used by: `src/app/internal/catalog/`.
 */
import { and, desc, eq, inArray, ne, notInArray } from 'drizzle-orm';

import type { AppDb } from '@/services/db/client';
import { catalogCandidates, catalogQualityIssues } from '@/services/db/schema';

import { activeCatalogCandidateSql } from './eligibility';

export interface ReviewCandidate {
  readonly id: string;
  readonly title: string;
  readonly sourceKey: string;
  readonly sourceUrl: string | null;
  readonly status: string;
  readonly confidence: string | null;
  readonly updatedAt: Date;
  readonly claims: Record<string, unknown>;
  readonly issues: readonly { severity: string; code: string; message: string }[];
}

export async function listReviewCandidates(db: AppDb, limit = 50): Promise<ReviewCandidate[]> {
  const rows = await db
    .select({
      id: catalogCandidates.id,
      title: catalogCandidates.candidateTitle,
      sourceKey: catalogCandidates.sourceKey,
      sourceUrl: catalogCandidates.sourceUrl,
      status: catalogCandidates.status,
      confidence: catalogCandidates.confidence,
      updatedAt: catalogCandidates.updatedAt,
      claims: catalogCandidates.claimsJson,
    })
    .from(catalogCandidates)
    .where(
      and(
        notInArray(catalogCandidates.status, ['promoted', 'skipped']),
        activeCatalogCandidateSql(),
      ),
    )
    .orderBy(desc(catalogCandidates.updatedAt))
    .limit(limit);
  if (rows.length === 0) return [];

  const issues = await db
    .select({
      candidateId: catalogQualityIssues.candidateId,
      severity: catalogQualityIssues.severity,
      code: catalogQualityIssues.code,
      message: catalogQualityIssues.message,
    })
    .from(catalogQualityIssues)
    .where(
      inArray(
        catalogQualityIssues.candidateId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(desc(catalogQualityIssues.createdAt));

  return rows.map((row) => {
    // The same issue is written on every run; show each code once, newest first.
    const byCode = new Map<string, ReviewCandidate['issues'][number]>();
    for (const i of issues) {
      if (i.candidateId === row.id && !byCode.has(i.code)) {
        byCode.set(i.code, { severity: i.severity, code: i.code, message: i.message });
      }
    }
    return { ...row, issues: [...byCode.values()] };
  });
}

export async function skipCandidate(db: AppDb, candidateId: string): Promise<void> {
  const now = new Date();
  await db
    .update(catalogCandidates)
    .set({
      status: 'skipped',
      decision: 'skip',
      retryAfter: null,
      lastDecisionAt: now,
      updatedAt: now,
    })
    // A page left open must not undo a promotion made elsewhere.
    .where(and(eq(catalogCandidates.id, candidateId), ne(catalogCandidates.status, 'promoted')));
}
