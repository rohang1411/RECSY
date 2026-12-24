import { afterEach, describe, expect, it, vi } from 'vitest';

const { structuredMock } = vi.hoisted(() => ({
  structuredMock: vi.fn(),
}));

vi.mock('@/services/llm', () => ({
  llm: {
    structured: structuredMock,
  },
}));

import {
  buildSearchVariants,
  fetchWikipediaSpecs,
  fetchWikitext,
  pickBestTitle,
  searchPhoneTitle,
  infoboxReleaseDate,
} from './wikipedia';

const SPEC = {
  display: { size_in: 6.3, resolution: '2622x1206' },
  chipset: 'Apple A19 Pro',
  ram_gb: 12,
  storage_options_gb: [256, 512, 1024],
  rear_cameras: [{ type: 'main' as const, mp: 48 }],
  battery_mah: 4800,
  charging: {},
  connectivity: {},
  os: 'iOS 26',
};

describe('Wikipedia catalog adapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    structuredMock.mockReset();
  });

  it('requests redirected wikitext from the parse API', async () => {
    let requestedUrl = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requestedUrl = url;
        return new Response(
          JSON.stringify({
            parse: { title: 'IPhone 17 Pro', wikitext: { '*': '{{Infobox mobile phone}}' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const result = await fetchWikitext('IPhone 17 Pro Max');

    expect(result).toMatchObject({ title: 'IPhone 17 Pro' });
    expect(new URL(requestedUrl).searchParams.get('redirects')).toBe('1');
  });

  it('builds deduped query variants without repeating brand tokens', () => {
    expect(buildSearchVariants('Honor', 'Honor Power2')).toEqual(['Honor Power2', 'Power2']);
    expect(buildSearchVariants('Apple', 'iPhone 17 Pro Max')).toEqual([
      'iPhone 17 Pro Max',
      'Apple iPhone 17 Pro Max',
    ]);
    expect(buildSearchVariants('Samsung', 'Galaxy S26 Plus')).toEqual([
      'Galaxy S26 Plus',
      'Samsung Galaxy S26 Plus',
      'Galaxy S26+',
      'Samsung Galaxy S26+',
      'Galaxy S26',
      'Samsung Galaxy S26',
    ]);
  });

  it('rejects mismatched generation titles and matches family or Plus variants', () => {
    expect(pickBestTitle(['Apple iPhone 15 Pro Max'], 'Apple', 'iPhone 17 Pro Max')).toBeNull();
    expect(pickBestTitle(['IPhone 17 Pro'], 'Apple', 'iPhone 17 Pro Max')).toBe('IPhone 17 Pro');
    expect(pickBestTitle(['POWER2'], 'Honor', 'Honor Power2')).toBeNull();
    expect(pickBestTitle(['Samsung Galaxy S26'], 'Samsung', 'Galaxy S26 Plus')).toBe(
      'Samsung Galaxy S26',
    );
    expect(pickBestTitle(['Galaxy S26+'], 'Samsung', 'Galaxy S26 Plus')).toBe('Galaxy S26+');
  });

  it('prefers canonical full-text results over wrong opensearch matches', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get('list') === 'search') {
          return new Response(JSON.stringify({ query: { search: [{ title: 'IPhone 17 Pro' }] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(['q', ['Apple iPhone 15 Pro Max'], [], []]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    await expect(searchPhoneTitle('Apple', 'iPhone 17 Pro Max')).resolves.toBe('IPhone 17 Pro');
  });

  it('returns null when search results do not match the model tokens', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get('list') === 'search') {
          return new Response(
            JSON.stringify({
              query: { search: [{ title: 'Anne Finucane' }, { title: 'PowerPC G4' }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(['q', [], [], []]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    await expect(searchPhoneTitle('Honor', 'Honor Power2')).resolves.toBeNull();
  });

  it('returns specs with diagnostics when an infobox is parsed', async () => {
    structuredMock.mockResolvedValue({ value: SPEC });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get('list') === 'search') {
          return new Response(JSON.stringify({ query: { search: [{ title: 'IPhone 17 Pro' }] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (parsed.searchParams.get('action') === 'opensearch') {
          return new Response(JSON.stringify(['q', [], [], []]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            parse: {
              title: 'IPhone 17 Pro',
              wikitext: { '*': '{{Infobox mobile phone\n| name = iPhone 17 Pro\n}}' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const deferred = await fetchWikipediaSpecs('Apple', 'iPhone 17 Pro', { allowLlm: false });
    expect(deferred.diagnostics.failureReason).toBe('llm-budget');
    expect(structuredMock).not.toHaveBeenCalled();

    const mismatch = await fetchWikipediaSpecs('Apple', 'iPhone 17 Pro Max');
    expect(mismatch.spec).toBeNull();
    expect(mismatch.diagnostics.failureReason).toBe('model-mismatch');
    expect(structuredMock).not.toHaveBeenCalled();

    const result = await fetchWikipediaSpecs('Apple', 'iPhone 17 Pro');

    expect(result.spec).toMatchObject({ chipset: 'Apple A19 Pro' });
    expect(result.diagnostics).toMatchObject({
      queriesTried: ['iPhone 17 Pro'],
      matchedTitle: 'IPhone 17 Pro',
      infobox: 'found',
      llmAttempted: true,
    });
    expect(result.diagnostics.specFieldCount).toBeGreaterThan(0);
    expect(structuredMock).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 8192 }));
  }, 10_000);

  it('extracts core specs deterministically before using the LLM', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get('list') === 'search') {
          return new Response(
            JSON.stringify({ query: { search: [{ title: 'Example Phone Pro' }] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (parsed.searchParams.get('action') === 'opensearch') {
          return new Response(JSON.stringify(['q', [], [], []]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            parse: {
              title: 'Example Phone Pro',
              wikitext: {
                '*': [
                  '{{Infobox mobile phone',
                  '| display = 6.3 in 2622 x 1206 OLED 120 Hz',
                  '| soc = Example X1',
                  '| memory = 12 GB RAM',
                  '| storage = 256 GB, 512 GB, 1 TB',
                  '| battery = 5000 mAh',
                  '| rear_camera = 50 MP wide camera with OIS',
                  '| front_camera = 12 MP',
                  '| os = Android 16',
                  '| charging = 45 W wired',
                  '| connectivity = Wi-Fi 7, Bluetooth 5.4, NFC, USB-C',
                  '}}',
                ].join('\n'),
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const result = await fetchWikipediaSpecs('Example', 'Phone Pro');

    expect(result.spec).toMatchObject({
      chipset: 'Example X1',
      ram_gb: 12,
      storage_options_gb: [256, 512, 1024],
      battery_mah: 5000,
      os: 'Android 16',
    });
    expect(result.diagnostics).toMatchObject({
      extractionMethod: 'deterministic',
      llmAttempted: false,
    });
    expect(structuredMock).not.toHaveBeenCalled();
  });

  it('requires model-specific extraction for shared template-heavy infoboxes', async () => {
    structuredMock.mockResolvedValue({
      value: {
        ...SPEC,
        battery_mah: 5088,
        display: { size_in: 6.9, resolution: '2868x1320', refresh_rate_hz: 120 },
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get('list') === 'search') {
          return new Response(JSON.stringify({ query: { search: [{ title: 'IPhone 17 Pro' }] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (parsed.searchParams.get('action') === 'opensearch') {
          return new Response(JSON.stringify(['q', [], [], []]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            parse: {
              title: 'IPhone 17 Pro',
              wikitext: {
                '*': [
                  '{{Infobox mobile phone',
                  '| soc = [[Apple A19|Apple A19 Pro]]',
                  '| memory = 12 GB [[LPDDR5X]]',
                  '| storage = {{ubl|256 GB|512 GB|1 TB|2 TB (Pro Max only)}}[[NVMe]]',
                  '| battery = {{ubl|Pro: 3988 mAh|Pro Max: 5088 mAh}}',
                  '| display = {{ubl|Pro: {{convert|6.3|in|mm|0|abbr=on}} {{resx|2622|1206}}-pixel resolution|Pro Max: {{convert|6.9|in|mm|0|abbr=on}} {{resx|2868|1320}}-pixel resolution|ProMotion technology up to 120 Hz}}',
                  '| os = Original: [[iOS 26]]',
                  '| rear_camera = {{Ubl|Fusion Main: 48MP, {{f/}}1.78, 24mm (wide)|Fusion Ultrawide: 48MP, {{f/}}2.2}}',
                  '| front_camera = {{Ubl|18MP Centre Stage camera}}',
                  '| charging = Up to 50% charge in 20 minutes with 40 W adaptor',
                  '| connectivity = [[Wi-Fi 7]], [[Bluetooth 6.0]], [[Near-field communication|NFC]], [[USB-C]]',
                  '| water_resist = [[IP68]] dust/water resistant',
                  '}}',
                ].join('\n'),
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const result = await fetchWikipediaSpecs('Apple', 'iPhone 17 Pro Max');

    expect(result.spec).toMatchObject({
      chipset: 'Apple A19 Pro',
      ram_gb: 12,
      storage_options_gb: [256, 512, 1024],
      battery_mah: 5088,
      os: 'iOS 26',
      rear_cameras: [{ type: 'main', mp: 48 }],
    });
    expect(result.spec?.display).toMatchObject({
      size_in: 6.9,
      resolution: '2868x1320',
      refresh_rate_hz: 120,
    });
    expect(result.diagnostics.extractionMethod).toBe('llm');
    expect(structuredMock.mock.calls[0]?.[0].messages[0].content).toContain(
      'Extract only Apple iPhone 17 Pro Max',
    );
  });
});

describe('infoboxReleaseDate', () => {
  const box = (released: string) => `{{Infobox mobile phone\n| released = ${released}\n}}`;
  const now = new Date('2026-12-24T00:00:00Z');

  it('reads a start-date template and written dates, taking the earliest market', () => {
    expect(infoboxReleaseDate(box('{{Start date and age|2026|9|19|df=y}}'), now)).toBe(
      '2026-09-19',
    );
    expect(infoboxReleaseDate(box('October 3, 2026 (China)<br>19 September 2026'), now)).toBe(
      '2026-09-19',
    );
  });

  it('gives no date for a month alone, an expected date or a future one', () => {
    expect(infoboxReleaseDate(box('September 2026'), now)).toBeUndefined();
    expect(infoboxReleaseDate(box('Expected 3 January 2026'), now)).toBeUndefined();
    expect(infoboxReleaseDate(box('{{start date|2027|1|5}}'), now)).toBeUndefined();
    expect(infoboxReleaseDate('{{Infobox mobile phone\n| announced = 1 May 2026\n}}', now)).toBe(
      undefined,
    );
  });
});
