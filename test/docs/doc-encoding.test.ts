/**
 * Purpose: fail when the maintained context docs contain mojibake (UTF-8 text that was decoded as cp1252/latin-1,
 * for example an em dash showing as "â€”").
 *
 * Contents: scans the current-state doc, the split context docs and logs, and the agent instructions.
 * Implementation notes: historical reports and ADRs are not scanned because some quote the garbled text on purpose.
 * Used by: `pnpm test` (Plan 35 WP-51).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..', '..');

// A lead byte (U+00C2..U+00F4) followed by cp1252 renderings of UTF-8 continuation bytes.
const MOJIBAKE = /[Â-ô][\u0080-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.md')) out.push(p);
  }
  return out;
}

const files = [
  join(root, 'AGENTS.md'),
  join(root, 'CLAUDE.md'),
  join(root, 'docs/CURRENT_STATE.md'),
  join(root, 'docs/RECSY_V2_PROJECT_CONTEXT.md'),
  ...walk(join(root, 'docs/context')),
];

describe('context docs encoding', () => {
  it('scans at least the split docs', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [f.slice(root.length + 1), f]))('%s has no mojibake', (_name, file) => {
    const lines = readFileSync(file as string, 'utf8').split('\n');
    const bad = lines
      .map((l, i) => (MOJIBAKE.test(l) ? `${i + 1}: ${l.slice(0, 80)}` : null))
      .filter(Boolean);
    expect(bad).toEqual([]);
  });

  it('detects the classic garbled em dash', () => {
    expect(MOJIBAKE.test('RECSY v2 â€” Project Context')).toBe(true);
    expect(MOJIBAKE.test('RECSY v2 — Project Context')).toBe(false);
  });
});
