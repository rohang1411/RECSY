/**
 * Publication date of an article page (Plan 35 WP-27).
 *
 * Contents: `extractPublishedDate`, `dateFromRawJson`.
 *
 * Notes: pure. Tries, in order, JSON-LD `datePublished` (also inside `@graph`), the `article:published_time` and
 * `og:` meta tags, other common `date` meta names, and the first `<time datetime>` inside an `<article>` or with an
 * `itemprop`/`pubdate` hint. A date in the future, before 2005, or unparseable is rejected, because a wrong date is
 * worse than none: freshness weighting and the long-term-review logic read it. It never uses the fetch time.
 * `dateFromRawJson` recovers a date already sitting in a stored source's `raw_json` (Reddit `created_utc`, a
 * `publishedAt` string) for the backfill, without any network call.
 *
 * Used by: `src/services/ingest/adapters/article.ts`, `scripts/sources-audit.ts`.
 */
import { parseHTML } from 'linkedom';

const MIN_YEAR = 2005;

function valid(value: unknown, now: Date): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const d = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  const t = d.getTime();
  if (!Number.isFinite(t)) return null;
  if (d.getUTCFullYear() < MIN_YEAR) return null;
  if (t > now.getTime() + 24 * 60 * 60 * 1000) return null;
  return d.toISOString();
}

function* jsonLdDates(node: unknown): Generator<unknown> {
  if (Array.isArray(node)) {
    for (const n of node) yield* jsonLdDates(n);
  } else if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    if ('datePublished' in o) yield o.datePublished;
    if ('@graph' in o) yield* jsonLdDates(o['@graph']);
  }
}

const META_NAMES = [
  'article:published_time',
  'og:article:published_time',
  'og:published_time',
  'datepublished',
  'date',
  'dc.date',
  'dc.date.issued',
  'pubdate',
  'publish-date',
  'parsely-pub-date',
  'sailthru.date',
];

export function extractPublishedDate(html: string, now: Date = new Date()): string | null {
  const { document } = parseHTML(html);

  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(script.textContent ?? '');
      for (const raw of jsonLdDates(data)) {
        const iso = valid(raw, now);
        if (iso) return iso;
      }
    } catch {
      // Malformed JSON-LD is common; skip it.
    }
  }

  for (const meta of document.querySelectorAll('meta')) {
    const name = (
      meta.getAttribute('property') ??
      meta.getAttribute('name') ??
      meta.getAttribute('itemprop') ??
      ''
    ).toLowerCase();
    if (!META_NAMES.includes(name)) continue;
    const iso = valid(meta.getAttribute('content'), now);
    if (iso) return iso;
  }

  const timeSelectors = [
    'article time[datetime]',
    'time[itemprop="datePublished"][datetime]',
    'time[pubdate][datetime]',
  ];
  for (const sel of timeSelectors) {
    const el = document.querySelector(sel);
    const iso = valid(el?.getAttribute('datetime'), now);
    if (iso) return iso;
  }
  return null;
}

/** A publication date already stored in a source's `raw_json`, for backfilling without a fetch. */
export function dateFromRawJson(
  raw: Record<string, unknown>,
  now: Date = new Date(),
): string | null {
  for (const key of ['publishedAt', 'published_at', 'datePublished', 'created_utc', 'createdUtc']) {
    const iso = valid(raw[key], now);
    if (iso) return iso;
  }
  return null;
}
