/**
 * <!-- not-a-metric:file -->
 * /s/[token]: read-only view of a shared recommendation (Plan 35 WP-43).
 *
 * Contents: the ranked phones and the review excerpts behind them, from the frozen snapshot.
 * Notes: public, not indexed. Unknown, expired and revoked links all render the not-found page.
 * Used by: links created by `ShareButton`.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { getDb } from '@/services/db/client';
import { readShare } from '@/services/share/shares';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Shared recommendation',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function SharedRecommendationPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const snapshot = await readShare(getDb(), token);
  if (!snapshot) notFound();

  return (
    <main className="px-grid-margin mx-auto max-w-3xl py-10">
      <p className="meta-label">Shared recommendation</p>
      <h1 className="font-display text-primary mt-3 text-3xl font-extrabold uppercase">
        Phones someone shortlisted with RECSY
      </h1>
      <ol className="mt-8 space-y-4">
        {snapshot.picks.map((pick, index) => (
          <li key={pick.slug} className="border-outline-variant border p-5">
            <p className="meta-label">Rank {index + 1}</p>
            <h2 className="text-primary mt-2 text-xl font-bold">
              <Link href={`/p/${pick.slug}`} className="hover:underline">
                {pick.brand} {pick.model}
              </Link>
            </h2>
            <p className="text-muted-foreground mt-2 text-sm leading-6">{pick.summary}</p>
            {pick.hasUnconfirmed ? (
              <p className="text-muted-foreground mt-2 text-xs">
                Some requirements could not be confirmed for this phone.
              </p>
            ) : null}
            {pick.evidence.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {pick.evidence.map((e) => (
                  <li
                    key={`${e.aspect}:${e.excerpt}`}
                    className="border-outline-variant text-muted-foreground border-l-2 pl-3 text-sm"
                  >
                    <span className="meta-label">{e.aspect}</span> “{e.excerpt}”
                    {e.sourceTitle ? <span className="text-xs"> ({e.sourceTitle})</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="mt-8">
        <Link href="/recommend" className="text-primary font-mono text-xs uppercase underline">
          Get your own recommendation
        </Link>
      </p>
    </main>
  );
}
