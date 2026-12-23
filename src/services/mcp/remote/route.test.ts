/**
 * The remote MCP endpoint, driven by the official SDK client through the real route handler (Plan 35 WP-41).
 *
 * Contents: handshake on both protocol eras, the four tools, refusals and limits. The database, the model and the
 * pipelines are fakes; nothing opens a socket.
 *
 * Used by: `pnpm test`.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/env';
import { AppError, RateLimitError } from '@/lib/errors';

const mocks = vi.hoisted(() => ({
  resolvePhone: vi.fn(),
  loadScorecards: vi.fn(),
  loadPhoneFacts: vi.fn(),
  qna: vi.fn(),
  recommend: vi.fn(),
  requestLimit: vi.fn(),
  modelBudget: vi.fn(),
}));

vi.mock('@/services/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/services/llm', () => ({ getLlm: () => ({}) }));
vi.mock('@/services/retrieval/factory', () => ({ createHybridRetriever: () => ({}) }));
vi.mock('@/services/mcp/remote/catalog-data', () => ({
  resolvePhone: mocks.resolvePhone,
  loadScorecards: mocks.loadScorecards,
  loadPhoneFacts: mocks.loadPhoneFacts,
}));
vi.mock('@/services/chat/answer-stream', () => ({ runPhoneQnaCollected: mocks.qna }));
vi.mock('@/services/recommender/run-recommendation', () => ({
  runRecommendationPipeline: mocks.recommend,
}));
vi.mock('@/services/mcp/remote/limits', () => ({
  consumeMcpRequestLimit: mocks.requestLimit,
  consumeMcpModelBudget: mocks.modelBudget,
}));

import { DELETE, GET, POST } from '@/app/api/mcp/route';

const KEY = 'k'.repeat(40);
const URL_ = 'http://localhost:3000/api/mcp';

const PIXEL = { id: 'p1', slug: 'pixel-9', brand: 'Google', model: 'Pixel 9' };
const IPHONE = { id: 'p2', slug: 'iphone-16', brand: 'Apple', model: 'iPhone 16' };
const CARD = [
  {
    aspect: 'camera',
    score: 8,
    confidence: 0.7,
    supporting: 3,
    dissenting: 1,
    summary: 'Good stills.',
    supportingCitations: [{ chunkId: 'c1', excerpt: 'sharp photos', url: 'https://example.com/r' }],
    dissentingCitations: [],
  },
];

async function connect(mode: 'auto' | 'legacy'): Promise<Client> {
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_), {
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === 'POST') return POST(request);
        return request.method === 'GET' ? GET() : DELETE();
      },
    }),
  );
  return client;
}

const textOf = (result: { content?: unknown }): string =>
  (result.content as { text: string }[])[0]!.text;

const rawPost = (headers: Record<string, string> = {}, body = '{}') =>
  POST(
    new Request(URL_, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body,
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  (env as { MCP_API_KEYS?: string }).MCP_API_KEYS = KEY;
  mocks.requestLimit.mockResolvedValue(undefined);
  mocks.modelBudget.mockResolvedValue(undefined);
  mocks.resolvePhone.mockImplementation(async (_db: unknown, text: string) => {
    if (text === 'pixel-9') return { phone: PIXEL };
    if (text === 'iphone-16') return { phone: IPHONE };
    return { candidates: ['Google Pixel 9', 'Google Pixel 9a'] };
  });
  mocks.loadScorecards.mockResolvedValue(new Map([['p1', CARD]]));
  mocks.loadPhoneFacts.mockResolvedValue([
    { ...PIXEL, msrpUsd: '799', spec: {} },
    { ...IPHONE, msrpUsd: '799', spec: {} },
  ]);
});

describe.each([
  ['auto', 'modern'],
  ['legacy', 'legacy'],
] as const)('remote MCP server, %s client', (mode, era) => {
  it('connects and lists the four tools in a stable order', async () => {
    const client = await connect(mode);
    expect(client.getProtocolEra()).toBe(era);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'ask_about_phone',
      'compare_phones',
      'get_scorecard',
      'recommend_phones',
    ]);
    expect(tools[0]!.inputSchema.required).toEqual(['phone', 'question']);
  });

  it('returns a scorecard with its citations without spending model budget', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'get_scorecard',
      arguments: { phone: 'pixel-9' },
    });
    expect(result.structuredContent).toEqual({
      phone: { slug: 'pixel-9', name: 'Google Pixel 9' },
      aspects: CARD,
    });
    expect(mocks.modelBudget).not.toHaveBeenCalled();
  });
});

describe('remote MCP tools', () => {
  it('answers a question with citations', async () => {
    mocks.qna.mockResolvedValue({
      text: 'It lasts a day [c:c1].',
      citations: [
        {
          chunkId: 'c1',
          sourceUrl: 'https://example.com/r',
          title: 'Review',
          type: 'article',
          anchor: null,
          startTs: null,
          excerpt: 'a full day',
        },
      ],
    });
    const client = await connect('auto');
    const result = await client.callTool({
      name: 'ask_about_phone',
      arguments: { phone: 'pixel-9', question: 'How is the battery?' },
    });
    expect(result.structuredContent).toMatchObject({
      answer: 'It lasts a day [c:c1].',
      citations: [{ chunkId: 'c1', url: 'https://example.com/r', excerpt: 'a full day' }],
    });
    expect(mocks.modelBudget).toHaveBeenCalledTimes(1);
    expect(mocks.qna.mock.calls[0]![0]).toMatchObject({
      phoneId: 'p1',
      query: 'How is the battery?',
    });
  });

  it('compares two phones with their scorecards', async () => {
    const client = await connect('auto');
    const result = await client.callTool({
      name: 'compare_phones',
      arguments: { phones: ['pixel-9', 'iphone-16'], region: 'in' },
    });
    const out = result.structuredContent as { region: string; phones: { scorecard: unknown[] }[] };
    expect(out.region).toBe('IN');
    expect(out.phones.map((p) => p.scorecard.length)).toEqual([1, 0]);
    expect(mocks.loadPhoneFacts.mock.calls[0]!.slice(1)).toEqual([['p1', 'p2'], 'IN']);
  });

  it('recommends with cited evidence for the aspects that decided the ranking', async () => {
    mocks.recommend.mockResolvedValue({
      kind: 'results',
      relaxed: [],
      topAspects: ['camera'],
      picks: [
        {
          phoneId: 'p1',
          slug: 'pixel-9',
          brand: 'Google',
          model: 'Pixel 9',
          score: 0.8,
          summary: 'Strong camera.',
          msrpUsd: '799',
          localPrice: null,
          localCurrency: null,
        },
      ],
    });
    const client = await connect('auto');
    const result = await client.callTool({
      name: 'recommend_phones',
      arguments: { need: 'best camera under 800 dollars' },
    });
    expect(result.structuredContent).toMatchObject({
      kind: 'results',
      region: 'US',
      picks: [{ slug: 'pixel-9', evidence: CARD }],
    });
  });

  it('passes a clarifying question back', async () => {
    mocks.recommend.mockResolvedValue({ kind: 'clarify', clarifyingQuestion: 'What budget?' });
    const client = await connect('auto');
    const result = await client.callTool({
      name: 'recommend_phones',
      arguments: { need: 'a phone' },
    });
    expect(result.structuredContent).toEqual({ kind: 'clarify', question: 'What budget?' });
  });

  it('asks the caller to choose when a name matches several phones', async () => {
    const client = await connect('auto');
    const result = await client.callTool({ name: 'get_scorecard', arguments: { phone: 'pixel' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Google Pixel 9a');
  });

  it('reports an exhausted budget and does not call the model', async () => {
    mocks.modelBudget.mockRejectedValue(
      new AppError('PLATFORM_PAUSED', 'RECSY is paused.', { status: 503 }),
    );
    const client = await connect('auto');
    const result = await client.callTool({
      name: 'ask_about_phone',
      arguments: { phone: 'pixel-9', question: 'battery?' },
    });
    expect(result.isError).toBe(true);
    expect(mocks.qna).not.toHaveBeenCalled();
  });

  it('does not put an internal failure in the tool result', async () => {
    mocks.loadScorecards.mockRejectedValue(new Error('relation "aspects" does not exist'));
    const client = await connect('auto');
    const result = await client.callTool({
      name: 'get_scorecard',
      arguments: { phone: 'pixel-9' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('The tool failed. Try again later.');
  });
});

describe('remote MCP refusals', () => {
  it('is off until a long enough key is configured', async () => {
    for (const value of [undefined, 'short']) {
      (env as { MCP_API_KEYS?: string }).MCP_API_KEYS = value;
      const res = await rawPost({ authorization: 'Bearer short' });
      expect(res.status).toBe(404);
    }
  });

  it('refuses a missing or wrong key before any limit is counted', async () => {
    const wrongKey = { authorization: `Bearer ${'x'.repeat(40)}` };
    for (const headers of [undefined, wrongKey]) {
      const res = await rawPost(headers);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    }
    expect(mocks.requestLimit).not.toHaveBeenCalled();
  });

  it('refuses a foreign browser origin even with a valid key', async () => {
    const res = await rawPost({
      authorization: `Bearer ${KEY}`,
      origin: 'https://attacker.example',
    });
    expect(res.status).toBe(403);
  });

  it('answers 429 when the key is over its request limit', async () => {
    mocks.requestLimit.mockRejectedValue(new RateLimitError({ windowStart: '2026-01-01' }));
    const res = await rawPost({ authorization: `Bearer ${KEY}` });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });

  it('allows only POST', () => {
    expect(GET().status).toBe(405);
    expect(DELETE().headers.get('allow')).toBe('POST');
  });
});
