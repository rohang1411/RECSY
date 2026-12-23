/**
 * <!-- not-a-metric:file -->
 * Create and remove a public link to the shown recommendation (Plan 35 WP-43).
 *
 * Contents: `ShareButton`.
 * Notes: the link is shown as text as well as copied, because the clipboard can be blocked.
 * Used by: `src/app/recommend/recommend-client.tsx`.
 */
'use client';

import { useState } from 'react';

const button =
  'border-outline text-primary hover:bg-primary hover:text-background inline-flex items-center border px-3 py-2 font-mono text-[11px] tracking-[0.16em] uppercase transition-colors disabled:opacity-50';

export function ShareButton({
  sessionId,
  turnIndex,
}: {
  readonly sessionId: string;
  readonly turnIndex: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function call(method: 'POST' | 'DELETE', body: object): Promise<Response | null> {
    setBusy(true);
    try {
      const res = await fetch('/api/share', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return res.ok ? res : null;
    } catch {
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    const res = await call('POST', { sessionId, turnIndex });
    if (!res) return setStatus('Could not create a link.');
    const { path } = (await res.json()) as { path: string };
    const link = new URL(path, window.location.origin).toString();
    setUrl(link);
    try {
      await navigator.clipboard.writeText(link);
      setStatus('Link copied. It shows these picks, not your messages.');
    } catch {
      setStatus('Copy the link below. It shows these picks, not your messages.');
    }
  }

  async function revoke() {
    if (!(await call('DELETE', { sessionId }))) return setStatus('Could not remove the link.');
    setUrl(null);
    setStatus('Links removed.');
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void create()}>
          Share these picks
        </button>
        {url ? (
          <button type="button" className={button} disabled={busy} onClick={() => void revoke()}>
            Remove link
          </button>
        ) : null}
      </div>
      {url ? (
        <input
          readOnly
          aria-label="Share link"
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          className="border-outline bg-background text-primary w-72 border px-2 py-1 font-mono text-xs"
        />
      ) : null}
      <span className="text-muted-foreground font-mono text-[11px]" role="status">
        {status}
      </span>
    </div>
  );
}
