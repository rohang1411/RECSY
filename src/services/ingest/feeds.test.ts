/**
 * Tests for reading feeds and judging a polling run.
 *
 * Pure — a fake `fetch`, no network.
 */
import { describe, expect, it, vi } from 'vitest';

import { decodeEntities } from './entities';
import { assessFeeds, fetchFeed, mapWithConcurrency, parseEditorialFeed } from './feeds';

const channelFeed = (author: string) => `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
  <entry><yt:videoId>abc123</yt:videoId><title>Pixel 11 review &amp; verdict</title>
    <author><name>${author}</name></author><published>2026-12-01T10:00:00+00:00</published></entry>
</feed>`;

const respond = (body: string, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(body, { status }));

describe('decodeEntities', () => {
  it('decodes named, decimal and hexadecimal references once', () => {
    expect(decodeEntities('A &amp; B &#8217; &#x27; &nbsp;|&amp;lt; &bogus;')).toBe(
      "A & B ’ '  |&lt; &bogus;",
    );
  });
});

describe('parseEditorialFeed', () => {
  it('reads an Atom link that carries other attributes before href', () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
      <title type="html"><![CDATA[Pixel&#8217;s camera]]></title>
      <link rel="alternate" type="text/html" href="https://example.com/a"/>
      <link rel="replies" href="https://example.com/a/comments"/>
      <published>2026-12-01T00:00:00Z</published></entry></feed>`;
    expect(parseEditorialFeed(atom)).toEqual([
      {
        url: 'https://example.com/a',
        title: 'Pixel’s camera',
        publishedAt: new Date('2026-12-01T00:00:00Z'),
      },
    ]);
  });

  it('reads an RSS item and keeps the query string of its link', () => {
    const rss = `<rss><channel><link>https://example.com</link><item>
      <title>Galaxy S26 &amp; S26+ compared</title><link>https://example.com/b?x=1&amp;y=2</link>
      </item><item><title>No link</title></item></channel></rss>`;
    expect(parseEditorialFeed(rss)).toEqual([
      {
        url: 'https://example.com/b?x=1&y=2',
        title: 'Galaxy S26 & S26+ compared',
        publishedAt: null,
      },
    ]);
  });
});

describe('fetchFeed', () => {
  const options = { url: 'https://example.com/feed', kind: 'youtube' as const, retryDelayMs: 0 };

  it('returns the entries of the expected channel', async () => {
    const result = await fetchFeed({
      ...options,
      expectedAuthor: "Tom's Guide",
      fetchImpl: respond(channelFeed('Tom’s Guide')),
    });
    expect(result).toMatchObject({
      ok: true,
      entries: [{ videoId: 'abc123', title: 'Pixel 11 review & verdict' }],
    });
  });

  it('reports another channel behind the id, without retrying', async () => {
    const fetchImpl = respond(channelFeed('Techquickie'));
    const result = await fetchFeed({ ...options, expectedAuthor: 'PhoneBuff', fetchImpl });
    expect(result).toEqual({
      ok: false,
      wrongChannel: true,
      reason: 'channel is "Techquickie", expected "PhoneBuff"',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries once and reports the status of a dead feed', async () => {
    const fetchImpl = respond('', 404);
    expect(await fetchFeed({ ...options, fetchImpl })).toEqual({ ok: false, reason: 'HTTP 404' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('treats a page with nothing readable as a failure, not an empty feed', async () => {
    const result = await fetchFeed({ ...options, fetchImpl: respond('<html>consent</html>') });
    expect(result).toEqual({ ok: false, reason: 'no readable entries' });
  });
});

describe('assessFeeds', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const fine = (name: string) => ({
    name,
    kind: 'youtube' as const,
    result: { ok: true as const, entries: [] },
  });
  const broken = (name: string, lastPolledAt: Date | null) => ({
    name,
    kind: 'youtube' as const,
    result: { ok: false as const, reason: 'HTTP 500' },
    lastPolledAt,
  });
  const others = ['a', 'b', 'c', 'd', 'e'].map(fine);

  it('lists one failed poll of a healthy channel without failing the run', () => {
    const health = assessFeeds([...others, broken('x', new Date('2026-12-24T06:00:00Z'))], now);
    expect(health).toEqual({ failed: ['x: HTTP 500'], problems: [] });
  });

  it('fails the run for a channel that stays broken or was never read', () => {
    expect(
      assessFeeds([...others, broken('old', new Date('2026-12-20T00:00:00Z'))], now).problems,
    ).toEqual(['old: HTTP 500']);
    expect(assessFeeds([...others, broken('new', null)], now).problems).toEqual(['new: HTTP 500']);
  });

  it('lets a short server outage across many recently read channels pass', () => {
    const recent = new Date('2026-12-24T06:00:00Z');
    const down = ['x', 'y', 'z'].map((name) => broken(name, recent));
    const health = assessFeeds([fine('a'), ...down], now);
    expect(health.problems).toEqual([]);
    expect(health.failed).toHaveLength(3);
  });

  it('still fails the run when that outage lasts past three days', () => {
    const old = new Date('2026-12-20T00:00:00Z');
    const down = ['x', 'y'].map((name) => broken(name, old));
    expect(assessFeeds([fine('a'), ...down], now).problems).toEqual([
      'x: HTTP 500',
      'y: HTTP 500',
      '2 of 3 feeds failed',
    ]);
  });

  it('fails the run for a wrong channel, a publication feed, or many failures at once', () => {
    const recent = new Date('2026-12-24T06:00:00Z');
    const wrong = {
      ...broken('w', recent),
      result: { ok: false as const, reason: 'channel is "Z"', wrongChannel: true },
    };
    const editorial = { ...broken('site.com', null), kind: 'editorial' as const };
    expect(assessFeeds([...others, wrong], now).problems).toEqual(['w: channel is "Z"']);
    expect(assessFeeds([...others, editorial], now).problems).toEqual(['site.com: HTTP 500']);
    // A missing channel is not a passing outage, however recently it was read.
    const gone = { ...broken('x', recent), result: { ok: false as const, reason: 'HTTP 404' } };
    expect(assessFeeds([fine('a'), gone], now).problems).toEqual(['1 of 2 feeds failed']);
  });
});

describe('mapWithConcurrency', () => {
  it('keeps the order and never runs more than the limit', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapWithConcurrency([3, 1, 2, 0], 2, async (ms) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running -= 1;
      return ms * 10;
    });
    expect(out).toEqual([30, 10, 20, 0]);
    expect(peak).toBe(2);
  });
});
