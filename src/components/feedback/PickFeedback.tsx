/**
 * <!-- not-a-metric:file -->
 * "Good pick" and "Not for me" on a recommendation card (Plan 35 WP-43).
 *
 * Contents: `PickFeedback`.
 * Notes: sits above the card's full-size link, so it needs its own pointer events.
 * Used by: `src/app/recommend/recommend-client.tsx`.
 */
'use client';

import { useState } from 'react';

import { sendFeedback } from './send-feedback';

const button =
  'border-outline-variant bg-surface-container/70 text-muted-foreground hover:border-primary hover:text-primary aria-pressed:border-primary aria-pressed:text-primary pointer-events-auto border px-2.5 py-1 font-mono text-[10px] tracking-wider uppercase disabled:opacity-50';

export function PickFeedback({
  sessionId,
  turnIndex,
  phoneId,
}: {
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly phoneId: string;
}) {
  const [rating, setRating] = useState<'up' | 'down' | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function send(next: 'up' | 'down') {
    setBusy(true);
    const ok = await sendFeedback({
      target: 'pick',
      sessionId,
      turnIndex,
      phoneId,
      rating: next,
    });
    if (ok) setRating(next);
    setFailed(!ok);
    setBusy(false);
  }

  return (
    <div className="mt-3 flex items-center gap-2" role="group" aria-label="Rate this pick">
      {(['up', 'down'] as const).map((value) => (
        <button
          key={value}
          type="button"
          className={button}
          aria-pressed={rating === value}
          disabled={busy}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void send(value);
          }}
        >
          {value === 'up' ? 'Good pick' : 'Not for me'}
        </button>
      ))}
      {failed ? (
        <span className="text-muted-foreground font-mono text-[10px]" role="status">
          Could not save.
        </span>
      ) : null}
    </div>
  );
}
