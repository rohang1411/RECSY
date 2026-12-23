/**
 * Thirty agent tasks for the remote MCP server, and how a model's choice is scored (Plan 35 WP-41).
 *
 * Contents: `MCP_TASKS`, `scoreMcpChoice`, `summariseMcpResults`.
 *
 * Notes: written by hand, not collected from users. A task passes when the model picks the expected tool and its
 * arguments name the expected phones. It measures whether the tool names and descriptions are clear to a model,
 * not whether the answers are right (`pnpm eval:answers` does that).
 *
 * Used by: `scripts/eval-mcp.ts`.
 */
import type { MCP_TOOL_NAMES } from '@/services/mcp/remote/tools';

export interface McpTask {
  readonly id: string;
  readonly prompt: string;
  readonly tool: (typeof MCP_TOOL_NAMES)[number];
  /** Lower-case fragments, one per phone, that the arguments must name. */
  readonly phones?: readonly string[];
}

const ask = (id: string, prompt: string, phone: string): McpTask => ({
  id,
  prompt,
  tool: 'ask_about_phone',
  phones: [phone],
});
const card = (id: string, prompt: string, phone: string): McpTask => ({
  id,
  prompt,
  tool: 'get_scorecard',
  phones: [phone],
});
const compare = (id: string, prompt: string, ...phones: string[]): McpTask => ({
  id,
  prompt,
  tool: 'compare_phones',
  phones,
});
const recommend = (id: string, prompt: string): McpTask => ({
  id,
  prompt,
  tool: 'recommend_phones',
});

export const MCP_TASKS: readonly McpTask[] = [
  ask('ask-1', 'Does the Pixel 9 get hot while charging?', 'pixel'),
  ask('ask-2', 'What do reviewers say about call quality on the iPhone 16?', 'iphone'),
  ask('ask-3', 'Is the Galaxy S25 good for taking photos at night?', 's25'),
  ask('ask-4', 'Have people reported display flicker on the OnePlus 13?', 'oneplus'),
  ask('ask-5', 'How long does the Nothing Phone 3 battery last with heavy use?', 'nothing'),
  ask('ask-6', 'Can the Pixel 9a record stable video while walking?', '9a'),
  ask('ask-7', 'Are there complaints about the iPhone 16 Pro camera button?', 'iphone'),
  ask('ask-8', 'Does the Galaxy Z Flip 6 have a visible screen crease?', 'flip'),
  card('card-1', 'Give me the aspect scores for the Pixel 9.', 'pixel'),
  card('card-2', 'How does the iPhone 16 rate across camera, battery and performance?', 'iphone'),
  card('card-3', 'Show the reviewer scorecard of the Galaxy S25 Ultra.', 's25'),
  card(
    'card-4',
    'What are the strongest and weakest areas of the OnePlus 13, as scored?',
    'oneplus',
  ),
  card('card-5', 'How confident are the ratings for the Nothing Phone 3?', 'nothing'),
  card('card-6', 'Out of ten, how is the Galaxy A56 rated overall by category?', 'a56'),
  compare('cmp-1', 'Pixel 9 or iPhone 16?', 'pixel', 'iphone'),
  compare('cmp-2', 'Put the Galaxy S25 and the OnePlus 13 side by side.', 's25', 'oneplus'),
  compare('cmp-3', 'Which has the better battery, the Pixel 9a or the Galaxy A56?', '9a', 'a56'),
  compare('cmp-4', 'Compare iPhone 16, Pixel 9 and Galaxy S25 for me.', 'iphone', 'pixel', 's25'),
  compare('cmp-5', 'What do I gain going from the iPhone 16 to the iPhone 16 Pro?', '16', 'pro'),
  compare('cmp-6', 'Nothing Phone 3 versus OnePlus 13: specs and prices.', 'nothing', 'oneplus'),
  compare(
    'cmp-7',
    'Is the Z Fold 6 worth more than the S25 Ultra for the same money?',
    'fold',
    's25',
  ),
  recommend('rec-1', 'I need a phone under $400 with a long battery life.'),
  recommend('rec-2', 'Suggest a compact phone with a very good camera.'),
  recommend('rec-3', 'What should I buy my parents? Simple to use, big screen, not expensive.'),
  recommend('rec-4', 'Best phone for mobile gaming around 40,000 rupees.'),
  recommend('rec-5', 'I shoot a lot of video and my budget is 1000 euros. Options?'),
  recommend('rec-6', 'A foldable phone that does not feel fragile, any ideas?'),
  recommend('rec-7', 'I want an Android phone with many years of updates.'),
  recommend('rec-8', 'Which three phones fit a student who takes photos and travels?'),
  recommend('rec-9', 'Cheap phone with NFC and a headphone jack.'),
];

export interface McpChoice {
  readonly tool: string;
  readonly args: unknown;
}

export interface McpTaskResult {
  readonly id: string;
  readonly toolCorrect: boolean;
  readonly argsCorrect: boolean;
}

export function scoreMcpChoice(task: McpTask, choice: McpChoice): McpTaskResult {
  const toolCorrect = choice.tool === task.tool;
  const args = (choice.args ?? {}) as { phone?: unknown; phones?: unknown; need?: unknown };
  const named = [args.phone, ...(Array.isArray(args.phones) ? args.phones : [])]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.toLowerCase());
  const argsCorrect = !toolCorrect
    ? false
    : task.phones
      ? named.length === task.phones.length &&
        task.phones.every((phone) => named.some((value) => value.includes(phone)))
      : typeof args.need === 'string' && args.need.trim().length > 0;
  return { id: task.id, toolCorrect, argsCorrect };
}

export function summariseMcpResults(results: readonly McpTaskResult[]): {
  readonly tasks: number;
  readonly toolCorrect: number;
  readonly argsCorrect: number;
  readonly failed: readonly string[];
} {
  return {
    tasks: results.length,
    toolCorrect: results.filter((r) => r.toolCorrect).length,
    argsCorrect: results.filter((r) => r.argsCorrect).length,
    failed: results.filter((r) => !r.argsCorrect).map((r) => r.id),
  };
}
