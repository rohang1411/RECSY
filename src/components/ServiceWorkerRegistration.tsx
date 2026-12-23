/**
 * Registers the offline service worker (`public/sw.js`).
 *
 * Contents: `ServiceWorkerRegistration`, which renders nothing.
 *
 * Notes: a failed registration only means there is no offline page, so it is ignored.
 *
 * Used by: the root layout.
 */
'use client';

import { useEffect } from 'react';

export function ServiceWorkerRegistration() {
  useEffect(() => {
    navigator.serviceWorker?.register('/sw.js').catch(() => undefined);
  }, []);
  return null;
}
