#!/usr/bin/env tsx
/**
 * Agent-task eval of the MCP tools (Plan 35 WP-41).
 *
 * Contents: for each of the thirty tasks, a model reads the server's own tool list and picks a tool and its
 * arguments; the choice is scored against the task.
 *
 * A task whose call fails is listed under `errored` and left out of the counts; `--only=id,id` reruns those.
 *
 * Notes: one model call per task, so thirty per run, paced by `--rpm` (default 4, under the Gemini free-tier
 * limit of 5 per minute per model). The tool list comes from the server code, so no running server or database
 * is needed.
 *
 * Used by: `pnpm eval:mcp`.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { env } from '@/env';
import { RequestPacer } from '@/services/eval/gold/judge';
import { MCP_TASKS, scoreMcpChoice, summariseMcpResults } from '@/services/eval/mcp/tasks';
import { getLlm } from '@/services/llm';
import { logger } from '@/services/logger';
import { createRecsyMcpServer } from '@/services/mcp/remote/tools';

const choiceSchema = z.object({
  tool: z.string(),
  phone: z.string().optional(),
  phones: z.array(z.string()).optional(),
  need: z.string().optional(),
});

async function listTools() {
  // Listing needs no dependency, so none is provided.
  const handler = createMcpHandler(
    () => createRecsyMcpServer({ log: logger } as Parameters<typeof createRecsyMcpServer>[0]),
    { responseMode: 'json' },
  );
  const client = new Client({ name: 'recsy-eval', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
      fetch: (input, init) => handler.fetch(new Request(input, init)),
    }),
  );
  const { tools } = await client.listTools();
  return tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

async function main() {
  const tools = await listTools();
  const llm = getLlm();
  const rpm = Number(process.argv.find((a) => a.startsWith('--rpm='))?.slice(6) ?? 4);
  const pacer = new RequestPacer(
    rpm,
    Number.MAX_SAFE_INTEGER,
    Date.now,
    (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  );
  const results = [];
  const errored: string[] = [];
  const models = new Set<string>();
  const only = process.argv
    .find((a) => a.startsWith('--only='))
    ?.slice(7)
    .split(',');
  for (const task of MCP_TASKS.filter((t) => !only || only.includes(t.id))) {
    await pacer.wait(0);
    try {
      const out = await llm.structured({
        model: env.LLM_CHAT_MODEL,
        messages: [
          {
            role: 'system',
            content: `You can call exactly one of these tools. Reply with its name and arguments.\n${JSON.stringify(tools)}`,
          },
          { role: 'user', content: task.prompt },
        ],
        schema: choiceSchema,
        schemaName: 'ToolChoice',
        temperature: 0,
        usageContext: { area: 'Evaluation', feature: 'MCP tool choice', taskClass: 'EXTRACTION' },
      });
      const { tool, ...args } = out.value;
      models.add(out.model);
      results.push(scoreMcpChoice(task, { tool, args }));
    } catch (error) {
      errored.push(task.id);
      process.stderr.write(
        `[eval:mcp] ${task.id}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  const summary = { ...summariseMcpResults(results), errored, models: [...models] };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    process.stderr.write(`[eval:mcp] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
