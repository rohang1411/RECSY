/**
 * /internal/catalog: discovered phones waiting for a decision, with their blockers and claims.
 *
 * Contents: the page.
 *
 * Notes: behind the internal layout (`INTERNAL_DASHBOARD_ENABLED` and operator sign-in).
 *
 * Used by: the internal navigation.
 */
import type { Metadata } from 'next';

import { InternalRefreshButton } from '@/app/internal/_components/internal-refresh-button';
import { listReviewCandidates } from '@/services/catalog/review';
import { getDb } from '@/services/db/client';
import { isOperatorAuthorized } from '@/services/internal/auth';

import { promoteAction, skipAction } from './actions';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Catalog Review | RECSY Internal' };

const button =
  'border-outline text-primary hover:bg-primary hover:text-background border px-4 py-2 font-mono text-[11px] tracking-wider uppercase';

export default async function CatalogReviewPage() {
  // The layout shows the sign-in form; this keeps the query from running for anyone else.
  if (!(await isOperatorAuthorized())) return null;
  const candidates = await listReviewCandidates(getDb());

  return (
    <div className="space-y-6">
      <header className="border-border-hairline flex flex-wrap items-center justify-between gap-4 border-b p-6 lg:p-8">
        <div>
          <h1 className="text-foreground text-2xl font-bold tracking-tight">Catalog Review</h1>
          <p className="text-muted-foreground mt-1 font-mono text-xs">
            Candidates that are neither promoted nor skipped, newest first.
          </p>
        </div>
        <InternalRefreshButton />
      </header>

      {candidates.length === 0 && (
        <p className="text-muted-foreground p-6 text-sm">Nothing is waiting for review.</p>
      )}
      <ul className="space-y-4 px-6 pb-8 lg:px-8">
        {candidates.map((c) => (
          <li key={c.id} className="border-border-hairline border p-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-foreground font-semibold">{c.title}</h2>
                <p className="text-muted-foreground font-mono text-xs">
                  {c.sourceKey} · {c.status}
                  {c.confidence ? ` · confidence ${c.confidence}` : ''}
                </p>
                {c.sourceUrl && /^https?:\/\//.test(c.sourceUrl) && (
                  <a
                    href={c.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs underline"
                  >
                    Source
                  </a>
                )}
              </div>
              <div className="flex gap-2">
                <form action={promoteAction}>
                  <input type="hidden" name="id" value={c.id} />
                  <button type="submit" className={button}>
                    Promote
                  </button>
                </form>
                <form action={skipAction}>
                  <input type="hidden" name="id" value={c.id} />
                  <button type="submit" className={button}>
                    Skip
                  </button>
                </form>
              </div>
            </div>
            {c.issues.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {c.issues.map((i) => (
                  <li key={i.code}>
                    <span className="font-mono text-xs uppercase">{i.severity}</span> {i.message}
                  </li>
                ))}
              </ul>
            )}
            <details className="mt-3">
              <summary className="cursor-pointer font-mono text-xs uppercase">Claims</summary>
              <pre className="bg-surface-container mt-2 max-h-80 overflow-auto p-3 text-xs">
                {JSON.stringify(c.claims, null, 2)}
              </pre>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}
