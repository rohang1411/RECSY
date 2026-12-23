/**
 * <!-- not-a-metric:file -->
 * Lists queued cases and records a verdict for each (Plan 35 WP-16).
 *
 * Contents: `ReviewClient`.
 * Notes: the access token stays in component state and is never stored.
 * Used by: `./page.tsx`.
 */
'use client';

import { useState } from 'react';

import type { ReviewItem } from '@/services/eval/online/review-queue';

const button =
  'border-outline text-primary hover:bg-primary hover:text-background border px-3 py-2 font-mono text-[11px] tracking-[0.16em] uppercase';
const field = 'border-outline bg-background text-primary border px-2 py-1 font-mono text-xs';

export function ReviewClient() {
  const [token, setToken] = useState('');
  const [items, setItems] = useState<readonly ReviewItem[] | null>(null);
  const [tags, setTags] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState('');

  async function call(init?: RequestInit) {
    setError('');
    const res = await fetch('/api/internal/eval/review-queue', {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-recsy-eval-token': token } : {}),
      },
    });
    if (res.ok) return res;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setError(body.error ?? 'Request failed');
    return null;
  }

  async function load() {
    const res = await call();
    if (res) setItems(((await res.json()) as { items: ReviewItem[] }).items);
  }

  async function judge(id: string, verdict: 'good' | 'bad' | 'skip') {
    const tag = tags[id]?.trim();
    const res = await call({
      method: 'POST',
      body: JSON.stringify({ id, verdict, ...(tag ? { tag } : {}) }),
    });
    if (res) setItems((current) => current?.filter((item) => item.id !== id) ?? null);
  }

  return (
    <div className="px-grid-margin mx-auto max-w-3xl py-10">
      <h1 className="font-display text-primary text-3xl font-extrabold uppercase">Review queue</h1>
      <div className="mt-4 flex flex-wrap gap-2">
        <input
          type="password"
          aria-label="Eval access token"
          placeholder="Eval access token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className={field}
        />
        <button type="button" className={button} onClick={() => void load()}>
          Load
        </button>
      </div>
      <p className="text-warning mt-3 text-sm" role="status">
        {error}
      </p>
      {items?.length === 0 ? (
        <p className="text-muted-foreground mt-4 text-sm">Nothing is waiting for review.</p>
      ) : null}
      <ul className="mt-4 space-y-4">
        {items?.map((item) => (
          <li key={item.id} className="border-outline-variant border p-4">
            <p className="meta-label">
              {item.stratum.replace(/_/g, ' ')}
              {item.phoneSlug ? ` · ${item.phoneSlug}` : ''}
            </p>
            <p className="text-primary mt-2 text-sm whitespace-pre-wrap">{item.question}</p>
            <p className="text-muted-foreground mt-2 text-sm whitespace-pre-wrap">
              {item.response}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <input
                aria-label="Failure tag"
                placeholder="Failure tag"
                maxLength={60}
                value={tags[item.id] ?? ''}
                onChange={(e) => setTags((t) => ({ ...t, [item.id]: e.target.value }))}
                className={field}
              />
              {(['good', 'bad', 'skip'] as const).map((verdict) => (
                <button
                  key={verdict}
                  type="button"
                  className={button}
                  onClick={() => void judge(item.id, verdict)}
                >
                  {verdict}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
