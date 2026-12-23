/**
 * The four tools of the remote MCP server (Plan 35 WP-41).
 *
 * Contents: `createRecsyMcpServer`, `McpToolDeps` and the tool names.
 *
 * Notes: every answer carries citations. Phones are accepted as a slug or a name, so a client needs no separate
 * search tool. Request text is never logged. `recommend_phones` and `ask_about_phone` call a model and spend the
 * key's daily budget; `compare_phones` and `get_scorecard` read the database only.
 *
 * Used by: `src/app/api/mcp/route.ts`.
 */
import { randomUUID } from 'node:crypto';

import { McpServer } from '@modelcontextprotocol/server';
import type { Logger } from 'pino';
import { z } from 'zod';

import { isAppError, publicErrorMessage } from '@/lib/errors';
import { isSupportedRegion } from '@/lib/regions';
import { runPhoneQnaCollected } from '@/services/chat/answer-stream';
import type { AppQueryDb } from '@/services/db/client';
import type { LlmProvider } from '@/services/llm/types';
import { runRecommendationPipeline } from '@/services/recommender/run-recommendation';
import type { HybridRetriever } from '@/services/retrieval/retriever';

import { loadPhoneFacts, loadScorecards, resolvePhone, type McpPhoneRef } from './catalog-data';

export const MCP_TOOL_NAMES = [
  'ask_about_phone',
  'compare_phones',
  'get_scorecard',
  'recommend_phones',
] as const;

export interface McpToolDeps {
  readonly db: AppQueryDb;
  readonly llm: () => LlmProvider;
  readonly retriever: () => HybridRetriever;
  readonly log: Logger;
  /** Called before a tool that calls a model. Throws when the key or the platform is out of room. */
  readonly spendModelBudget: () => Promise<void>;
}

const phoneInput = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe('A phone slug or name, for example "iphone-16-pro" or "Pixel 9"');

const regionInput = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isSupportedRegion, 'unsupported region code')
  .default('US')
  .describe('Two-letter region code used for prices, for example US or IN');

class ToolInputError extends Error {}

async function requirePhone(db: AppQueryDb, text: string): Promise<McpPhoneRef> {
  const found = await resolvePhone(db, text);
  if ('phone' in found) return found.phone;
  throw new ToolInputError(
    found.candidates.length > 0
      ? `"${text}" matches several phones. Choose one of: ${found.candidates.join(', ')}.`
      : `No phone in the catalog matches "${text}".`,
  );
}

const fullName = (phone: { brand: string; model: string }): string =>
  `${phone.brand} ${phone.model}`;

export function createRecsyMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer({ name: 'recsy', version: '1.0.0' });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  /** Runs one tool body and turns its result, or its failure, into an MCP tool result. */
  const run = async (tool: string, body: () => Promise<Record<string, unknown>>) => {
    const startedAt = Date.now();
    try {
      const result = await body();
      deps.log.info({ tool, ms: Date.now() - startedAt }, 'mcp tool call');
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (err) {
      let message = 'The tool failed. Try again later.';
      if (err instanceof ToolInputError) message = err.message;
      else if (isAppError(err)) message = publicErrorMessage(err);
      else deps.log.error({ err, tool }, 'mcp tool failed');
      return { content: [{ type: 'text' as const, text: message }], isError: true };
    }
  };

  // Registered in alphabetical order so `tools/list` is stable.
  server.registerTool(
    'ask_about_phone',
    {
      title: 'Ask about a phone',
      description:
        'Answer a question about one phone from collected reviews and discussions. The answer cites its passages as [c:<id>].',
      inputSchema: z.object({
        phone: phoneInput,
        question: z.string().trim().min(1).max(1_000),
      }),
      annotations: readOnly,
    },
    async ({ phone, question }) =>
      run('ask_about_phone', async () => {
        const target = await requirePhone(deps.db, phone);
        await deps.spendModelBudget();
        const result = await runPhoneQnaCollected({
          phoneId: target.id,
          query: question,
          retriever: deps.retriever(),
          llm: deps.llm(),
          log: deps.log,
          phoneMeta: { brand: target.brand, model: target.model },
        });
        return {
          phone: { slug: target.slug, name: fullName(target) },
          answer: result.text,
          citations: result.citations.map((c) => ({
            chunkId: c.chunkId,
            title: c.title,
            url: c.sourceUrl,
            type: c.type,
            ...(c.excerpt ? { excerpt: c.excerpt } : {}),
            ...(c.publishedAt ? { publishedAt: c.publishedAt } : {}),
          })),
        };
      }),
  );

  server.registerTool(
    'compare_phones',
    {
      title: 'Compare phones',
      description:
        'Compare two or three phones: specifications, prices and reviewer scorecards with cited quotes.',
      inputSchema: z.object({
        phones: z.array(phoneInput).min(2).max(3),
        region: regionInput,
      }),
      annotations: readOnly,
    },
    async ({ phones: wanted, region }) =>
      run('compare_phones', async () => {
        const targets: McpPhoneRef[] = [];
        for (const text of wanted) targets.push(await requirePhone(deps.db, text));
        const ids = [...new Set(targets.map((t) => t.id))];
        if (ids.length < 2) throw new ToolInputError('Name at least two different phones.');
        const [facts, cards] = await Promise.all([
          loadPhoneFacts(deps.db, ids, region),
          loadScorecards(deps.db, ids),
        ]);
        return {
          region,
          phones: facts.map(({ id, ...phone }) => ({ ...phone, scorecard: cards.get(id) ?? [] })),
        };
      }),
  );

  server.registerTool(
    'get_scorecard',
    {
      title: 'Get a scorecard',
      description:
        'Reviewer scores out of 10 for one phone, by aspect, with confidence, source counts and cited quotes.',
      inputSchema: z.object({ phone: phoneInput }),
      annotations: readOnly,
    },
    async ({ phone }) =>
      run('get_scorecard', async () => {
        const target = await requirePhone(deps.db, phone);
        const cards = await loadScorecards(deps.db, [target.id]);
        return {
          phone: { slug: target.slug, name: fullName(target) },
          aspects: cards.get(target.id) ?? [],
        };
      }),
  );

  server.registerTool(
    'recommend_phones',
    {
      title: 'Recommend phones',
      description:
        'Recommend phones for a need described in plain words, with budget and priorities. Returns picks with cited reviewer quotes, or a question to answer first.',
      inputSchema: z.object({
        need: z.string().trim().min(3).max(1_000),
        region: regionInput,
      }),
      annotations: readOnly,
    },
    async ({ need, region }) =>
      run('recommend_phones', async () => {
        await deps.spendModelBudget();
        const result = await runRecommendationPipeline({
          db: deps.db,
          llm: deps.llm(),
          // A fresh id: each call stands alone and reads no stored session.
          sessionId: randomUUID(),
          userMessage: need,
          regionCode: region,
          log: deps.log,
        });
        if (result.kind === 'clarify') {
          return { kind: 'clarify', question: result.clarifyingQuestion };
        }
        const cards = await loadScorecards(
          deps.db,
          result.picks.map((p) => p.phoneId),
        );
        return {
          kind: 'results',
          region,
          relaxed: result.relaxed,
          picks: result.picks.map((pick) => {
            const card = cards.get(pick.phoneId) ?? [];
            return {
              slug: pick.slug,
              name: fullName(pick),
              score: pick.score,
              summary: pick.summary,
              msrpUsd: pick.msrpUsd,
              localPrice: pick.localPrice,
              localCurrency: pick.localCurrency,
              unconfirmedMustHaves: pick.unconfirmedMustHaves ?? [],
              unverifiedDealBreakers: pick.unverifiedDealBreakers ?? [],
              evidence: card.filter((a) =>
                (result.topAspects as readonly string[]).includes(a.aspect),
              ),
            };
          }),
        };
      }),
  );

  return server;
}
