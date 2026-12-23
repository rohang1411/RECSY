/**
 * <!-- not-a-metric:file -->
 * Chips for a turn's constraints; removing one previews the picks without it (Plan 35 WP-43).
 *
 * Contents: `ConstraintChips`.
 * Notes: the preview comes from the ranker, not a model, so it costs no quota and is not saved.
 * Used by: `src/app/recommend/recommend-client.tsx`.
 */
'use client';

import Link from 'next/link';
import { useState } from 'react';

import { cn } from '@/lib/utils';

interface Rerank {
  readonly constraints: readonly { id: string; chip: string }[];
  readonly picks: readonly { slug: string; name: string }[] | null;
}

const button =
  'border-outline text-primary hover:bg-primary hover:text-background inline-flex items-center border px-3 py-2 font-mono text-[11px] tracking-[0.16em] uppercase transition-colors disabled:opacity-50';

export function ConstraintChips({
  sessionId,
  turnIndex,
}: {
  readonly sessionId: string;
  readonly turnIndex: number;
}) {
  const [data, setData] = useState<Rerank | null>(null);
  const [dropped, setDropped] = useState<readonly string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load(drop: readonly string[]) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/recommend/rerank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, turnIndex, drop }),
      });
      if (!res.ok) return setError('Could not load your filters.');
      setData((await res.json()) as Rerank);
      setDropped(drop);
    } catch {
      setError('Could not load your filters.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex w-full flex-col items-start gap-2">
      {!data ? (
        <button type="button" className={button} disabled={busy} onClick={() => void load([])}>
          Adjust filters
        </button>
      ) : data.constraints.length === 0 ? (
        <p className="text-muted-foreground text-sm">These picks had no filters to remove.</p>
      ) : (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filters on these picks">
          {data.constraints.map((c) => {
            const on = !dropped.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                disabled={busy}
                className={cn(button, !on && 'text-muted-foreground line-through')}
                onClick={() =>
                  void load(on ? [...dropped, c.id] : dropped.filter((id) => id !== c.id))
                }
              >
                {c.chip}
              </button>
            );
          })}
        </div>
      )}
      <div role="status" className="text-sm">
        {error ? <p className="text-muted-foreground">{error}</p> : null}
        {data?.picks ? (
          data.picks.length === 0 ? (
            <p className="text-muted-foreground">No phones match the remaining filters.</p>
          ) : (
            <p className="text-muted-foreground">
              Without the crossed-out filters:{' '}
              {data.picks.map((p, i) => (
                <span key={p.slug}>
                  {i > 0 ? ', ' : ''}
                  <Link href={`/p/${p.slug}`} className="text-primary underline">
                    {p.name}
                  </Link>
                </span>
              ))}
            </p>
          )
        ) : null}
      </div>
    </div>
  );
}
