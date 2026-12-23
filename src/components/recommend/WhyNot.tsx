/**
 * <!-- not-a-metric:file -->
 * "Why not this phone?" lookup under a set of picks (Plan 35 WP-43).
 *
 * Contents: `WhyNot`.
 * Notes: the answer comes from the ranker, not a model, so it costs no quota.
 * Used by: `src/app/recommend/recommend-client.tsx`.
 */
'use client';

import { useState, type FormEvent } from 'react';

export function WhyNot({
  sessionId,
  turnIndex,
}: {
  readonly sessionId: string;
  readonly turnIndex: number;
}) {
  const [phone, setPhone] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);

  async function ask(e: FormEvent) {
    e.preventDefault();
    if (phone.trim().length < 2) return;
    setBusy(true);
    try {
      const res = await fetch('/api/recommend/why-not', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, turnIndex, phone: phone.trim() }),
      });
      const body = (await res.json()) as { answer?: string };
      setAnswer(res.ok && body.answer ? body.answer : 'Could not check that phone.');
    } catch {
      setAnswer('Could not check that phone.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void ask(e)} className="flex flex-col items-start gap-2">
      <div className="flex gap-2">
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          maxLength={80}
          aria-label="Phone to compare with these picks"
          placeholder="Why not another phone?"
          className="border-outline bg-background text-primary w-64 border px-2 py-1 font-mono text-xs"
        />
        <button
          type="submit"
          disabled={busy || phone.trim().length < 2}
          className="border-outline text-primary hover:bg-primary hover:text-background border px-3 py-2 font-mono text-[11px] tracking-[0.16em] uppercase transition-colors disabled:opacity-50"
        >
          Check
        </button>
      </div>
      <p className="text-muted-foreground max-w-prose text-sm" role="status">
        {answer}
      </p>
    </form>
  );
}
