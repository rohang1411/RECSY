/**
 * "Email me about price drops and new reviews" toggle on a phone page (Plan 35 WP-43).
 *
 * Contents: `PhoneAlertButton`.
 *
 * Notes: renders nothing unless the server says alerts are available for this visitor (signed in, email configured).
 *
 * Used by: `./page.tsx`.
 */
'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';

export function PhoneAlertButton({ phoneSlug }: { phoneSlug: string }) {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/account/alerts?phone=${encodeURIComponent(phoneSlug)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { available?: boolean; subscribed?: boolean } | null) => {
        if (live && body?.available) setSubscribed(body.subscribed === true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [phoneSlug]);

  if (subscribed === null) return null;

  const toggle = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/account/alerts', {
        method: subscribed ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phoneSlug }),
      });
      if (!res.ok) throw new Error('request failed');
      setSubscribed(!subscribed);
    } catch {
      toast.error('Could not update the alert. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-grid-margin pt-10">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        aria-pressed={subscribed}
        className="border-outline text-primary hover:bg-primary hover:text-background inline-flex h-12 items-center border px-6 font-mono text-[11px] tracking-[0.18em] uppercase transition-colors disabled:opacity-40"
      >
        {subscribed ? 'Alerts on: stop emails' : 'Email me price drops and new reviews'}
      </button>
    </div>
  );
}
