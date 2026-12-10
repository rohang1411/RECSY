/**
 * Tests for publication date extraction.
 *
 * Contents: JSON-LD, meta tags, time elements, rejection rules and the raw_json recovery.
 *
 * Notes: Plan 35 WP-27. Fixed HTML strings and a fixed clock.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { dateFromRawJson, extractPublishedDate } from './published-date';

const now = new Date('2026-12-10T00:00:00Z');
const page = (head: string, body = '') => `<html><head>${head}</head><body>${body}</body></html>`;

describe('extractPublishedDate', () => {
  it('reads JSON-LD datePublished, including inside @graph', () => {
    const a = page(
      '<script type="application/ld+json">{"@type":"Article","datePublished":"2025-03-04T10:00:00Z"}</script>',
    );
    expect(extractPublishedDate(a, now)).toBe('2025-03-04T10:00:00.000Z');
    const b = page(
      '<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":"NewsArticle","datePublished":"2024-01-02"}]}</script>',
    );
    expect(extractPublishedDate(b, now)).toBe('2024-01-02T00:00:00.000Z');
  });

  it('skips broken JSON-LD and falls back to meta tags', () => {
    const html = page(
      '<script type="application/ld+json">{oops</script><meta property="article:published_time" content="2023-06-07T08:09:10+00:00">',
    );
    expect(extractPublishedDate(html, now)).toBe('2023-06-07T08:09:10.000Z');
  });

  it('falls back to a time element inside the article', () => {
    const html = page('', '<article><time datetime="2022-11-30">Nov 30</time></article>');
    expect(extractPublishedDate(html, now)).toBe('2022-11-30T00:00:00.000Z');
  });

  it('rejects future, ancient and unparseable dates, and returns null without any date', () => {
    expect(extractPublishedDate(page('<meta name="date" content="2030-01-01">'), now)).toBeNull();
    expect(extractPublishedDate(page('<meta name="date" content="1999-01-01">'), now)).toBeNull();
    expect(extractPublishedDate(page('<meta name="date" content="soon">'), now)).toBeNull();
    expect(extractPublishedDate(page(''), now)).toBeNull();
  });
});

describe('dateFromRawJson', () => {
  it('reads a Reddit created_utc in seconds and a publishedAt string', () => {
    expect(dateFromRawJson({ created_utc: 1_700_000_000 }, now)).toBe('2023-11-14T22:13:20.000Z');
    expect(dateFromRawJson({ publishedAt: '2024-05-06T00:00:00Z' }, now)).toBe(
      '2024-05-06T00:00:00.000Z',
    );
    expect(dateFromRawJson({ videoId: 'x' }, now)).toBeNull();
  });
});
