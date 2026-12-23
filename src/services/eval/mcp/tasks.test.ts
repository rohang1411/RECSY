/**
 * The MCP agent task set and its scorer (Plan 35 WP-41).
 *
 * Used by: `pnpm test`.
 */
import { describe, expect, it } from 'vitest';

import { MCP_TOOL_NAMES } from '@/services/mcp/remote/tools';

import { MCP_TASKS, scoreMcpChoice, summariseMcpResults } from './tasks';

const task = MCP_TASKS.find((t) => t.id === 'cmp-1')!;

describe('MCP agent tasks', () => {
  it('has thirty uniquely named tasks covering every tool', () => {
    expect(new Set(MCP_TASKS.map((t) => t.id)).size).toBe(30);
    expect(new Set(MCP_TASKS.map((t) => t.tool))).toEqual(new Set(MCP_TOOL_NAMES));
  });

  it('passes a choice that names the expected phones in any order', () => {
    expect(
      scoreMcpChoice(task, {
        tool: 'compare_phones',
        args: { phones: ['iPhone 16', 'Pixel 9'] },
      }),
    ).toEqual({ id: 'cmp-1', toolCorrect: true, argsCorrect: true });
  });

  it('fails a wrong tool, a missing phone and an extra phone', () => {
    const results = [
      scoreMcpChoice(task, { tool: 'ask_about_phone', args: { phone: 'Pixel 9' } }),
      scoreMcpChoice(task, { tool: 'compare_phones', args: { phones: ['Pixel 9'] } }),
      scoreMcpChoice(task, {
        tool: 'compare_phones',
        args: { phones: ['Pixel 9', 'iPhone 16', 'Galaxy S25'] },
      }),
    ];
    expect(results.map((r) => r.argsCorrect)).toEqual([false, false, false]);
    expect(summariseMcpResults(results)).toMatchObject({ tasks: 3, toolCorrect: 2 });
  });
});
