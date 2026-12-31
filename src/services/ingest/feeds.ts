/**
 * Read creator and publication feeds, and say which of them did not work.
 *
 * Contents: `parseEditorialFeed`, `fetchFeed`, `assessFeeds` and `mapWithConcurrency`.
 *
 * Notes: a feed that cannot be read is a failure, never an empty list. Returning `[]` hid 26 channel ids that did
 * not exist, one that belonged to another channel and two dead publication feeds. A YouTube feed is also checked
 * against the channel name the seed expects, because a wrong id that happens to exist answers normally.
 *
 * Used by: `scripts/source-watch.ts`, `scripts/check-pipeline-health.ts`.
 */
import { DOMParser } from 'linkedom';

import { parseYouTubeRss } from './adapters/youtube-channel';
import { decodeEntities } from './entities';

import { BOT_USER_AGENT } from './http';

export interface FeedEntry {
  readonly url: string;
  readonly title: string;
  readonly publishedAt: Date | null;
  readonly videoId?: string;
  /** Channel name, on YouTube entries only. */
  readonly author?: string;
}

export type FeedResult =
  | { readonly ok: true; readonly entries: readonly FeedEntry[] }
  | { readonly ok: false; readonly reason: string; readonly wrongChannel?: boolean };

export interface FetchFeedOptions {
  readonly url: string;
  readonly kind: 'youtube' | 'editorial';
  /** The channel name a YouTube feed must carry. */
  readonly expectedAuthor?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly attempts?: number;
  readonly retryDelayMs?: number;
}

// GSMArena and others answer a longer agent string with a redirect loop.

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value.trim());
  return Number.isNaN(date.getTime()) ? null : date;
}

/** RSS 2.0 `<item>` and Atom `<entry>` elements. */
export function parseEditorialFeed(xml: string): FeedEntry[] {
  const document = new DOMParser().parseFromString(xml, 'text/xml');
  const out: FeedEntry[] = [];
  for (const item of document.querySelectorAll('item, entry')) {
    // RSS puts the address in the element, Atom in `href`. Atom also links replies and enclosures.
    const link = [...item.querySelectorAll('link')].find((candidate) => {
      const rel = candidate.getAttribute('rel');
      return !rel || rel === 'alternate';
    });
    const url = (link?.getAttribute('href') ?? link?.textContent ?? '').trim();
    // CDATA is literal text to the XML parser, and publishers put character references inside it.
    const title = decodeEntities(item.querySelector('title')?.textContent ?? '')
      .replace(/<!\[CDATA\[|\]\]>/g, '')
      .trim();
    if (!url.startsWith('http') || !title) continue;
    const published = item.querySelector('pubDate, published, updated')?.textContent;
    out.push({ url, title, publishedAt: parseDate(published) });
  }
  return out;
}

function parseChannelFeed(xml: string): FeedEntry[] {
  return parseYouTubeRss(xml).map((entry) => ({
    url: entry.url,
    title: entry.title,
    publishedAt: parseDate(entry.publishedAt),
    videoId: entry.videoId,
    author: entry.channelTitle,
  }));
}

/** "Tom’s Guide" and "Tom's Guide" are one name. */
function sameName(a: string, b: string): boolean {
  const key = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return key(a) === key(b);
}

async function attempt(options: FetchFeedOptions): Promise<FeedResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  try {
    const res = await fetchImpl(options.url, {
      headers: {
        'User-Agent': BOT_USER_AGENT,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const xml = await res.text();
    const entries = options.kind === 'youtube' ? parseChannelFeed(xml) : parseEditorialFeed(xml);
    if (entries.length === 0) return { ok: false, reason: 'no readable entries' };
    const author = entries[0]?.author;
    if (options.expectedAuthor && !(author && sameName(author, options.expectedAuthor))) {
      return {
        ok: false,
        wrongChannel: true,
        reason: `channel is "${author ?? 'unnamed'}", expected "${options.expectedAuthor}"`,
      };
    }
    return { ok: true, entries };
  } catch (err) {
    // `fetch` says only "TypeError"; what went wrong is in the cause.
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
    return { ok: false, reason: cause || (err instanceof Error ? err.name : 'fetch failed') };
  }
}

/** Fetch a feed, trying again once: YouTube answers 404 or 500 now and then for a channel that exists. */
export async function fetchFeed(options: FetchFeedOptions): Promise<FeedResult> {
  let result = await attempt(options);
  for (let tried = 1; tried < (options.attempts ?? 2); tried++) {
    if (result.ok || result.wrongChannel) break;
    await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 3_000));
    result = await attempt(options);
  }
  return result;
}

export interface FeedOutcome {
  readonly name: string;
  readonly kind: 'youtube' | 'editorial';
  readonly result: FeedResult;
  /** When this channel was last read successfully. */
  readonly lastPolledAt?: Date | null;
}

/** A channel that has not answered for this long is broken, not busy. */
const STALE_AFTER_MS = 72 * 60 * 60 * 1000;
const MAX_FAILED_SHARE = 0.25;

/**
 * Decide whether a run should be reported as failed. One channel failing once is noise; a wrong channel, a channel
 * that keeps failing, a publication feed that fails, or many feeds at once needs a person.
 *
 * A server error on a channel that was read within the last three days does not count towards "many at once".
 * YouTube answers 503 for every channel on some runs and normally on the next, and a feed lists recent videos, so
 * nothing is lost. An outage that lasts still fails the run, once the channels grow stale.
 */
export function assessFeeds(
  outcomes: readonly FeedOutcome[],
  now: Date = new Date(),
): { readonly failed: readonly string[]; readonly problems: readonly string[] } {
  const failed: string[] = [];
  const problems: string[] = [];
  let passing = 0;
  for (const { name, kind, result, lastPolledAt } of outcomes) {
    if (result.ok) continue;
    const line = `${name}: ${result.reason}`;
    failed.push(line);
    const stale = !lastPolledAt || now.getTime() - lastPolledAt.getTime() > STALE_AFTER_MS;
    if (result.wrongChannel || kind === 'editorial' || stale) problems.push(line);
    else if (/^HTTP 5\d\d$/.test(result.reason)) passing += 1;
  }
  if (outcomes.length > 0 && (failed.length - passing) / outcomes.length > MAX_FAILED_SHARE) {
    problems.push(`${failed.length} of ${outcomes.length} feeds failed`);
  }
  return { failed, problems };
}

/** Run `task` over `items`, at most `limit` at a time, keeping the order of the results. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await task(items[index]!);
      }
    }),
  );
  return results;
}
