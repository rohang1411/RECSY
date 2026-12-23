/**
 * <!-- not-a-metric:file -->
 * Thumbs up or down on a Q&A answer, with an optional reason (Plan 35 WP-43).
 *
 * Contents: `AnswerFeedback`.
 * Notes: the rating is stored on the first click; the reason form only adds detail to a "no".
 * Used by: `src/app/p/[slug]/phone-chat.tsx`.
 */
'use client';

import { useState } from 'react';

import { sendFeedback } from './send-feedback';

const REASONS = [
  ['wrong_spec', 'Wrong spec'],
  ['unsupported', 'Sources do not say this'],
  ['unhelpful', 'Not helpful'],
  ['other', 'Something else'],
] as const;

const button =
  'border-outline-variant text-muted-foreground hover:border-primary hover:text-primary aria-pressed:border-primary aria-pressed:text-primary border px-3 py-1.5 font-mono text-[11px] tracking-wider uppercase disabled:opacity-50';

export function AnswerFeedback({ queryId }: { readonly queryId: string }) {
  const [rating, setRating] = useState<'up' | 'down' | null>(null);
  const [reason, setReason] = useState<string>('wrong_spec');
  const [sentence, setSentence] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'saved' | 'failed'>('idle');

  async function send(next: 'up' | 'down', detail?: Record<string, unknown>) {
    setState('sending');
    const ok = await sendFeedback({ target: 'answer', queryId, rating: next, ...detail });
    if (ok) setRating(next);
    setState(ok ? 'saved' : 'failed');
  }

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Rate this answer">
        {(['up', 'down'] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={button}
            aria-pressed={rating === value}
            disabled={state === 'sending'}
            onClick={() => void send(value)}
          >
            {value === 'up' ? 'Helpful' : 'Not right'}
          </button>
        ))}
        <span className="text-muted-foreground font-mono text-[11px]" role="status">
          {state === 'saved' ? 'Thanks, saved.' : state === 'failed' ? 'Could not save.' : ''}
        </span>
      </div>
      {rating === 'down' ? (
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void send('down', { reason, ...(sentence.trim() ? { sentence } : {}) });
          }}
        >
          <select
            aria-label="What was wrong"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="border-outline bg-background text-primary border px-2 py-1.5 font-mono text-xs"
          >
            {REASONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <input
            aria-label="Which sentence (optional)"
            placeholder="Which sentence? (optional)"
            value={sentence}
            maxLength={500}
            onChange={(e) => setSentence(e.target.value)}
            className="border-outline bg-background text-primary flex-1 border px-2 py-1.5 font-mono text-xs"
          />
          <button type="submit" className={button} disabled={state === 'sending'}>
            Send
          </button>
        </form>
      ) : null}
    </div>
  );
}
