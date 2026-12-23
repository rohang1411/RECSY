import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-codebase-consistency.ts');
// The `.bin` shim is not executable on Windows, so run the CLI with Node itself.
const TSX = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const REPORT = path.join('.system', 'diagnostics', 'code_hygiene_status.json');

/**
 * The script resolves repo paths from `process.cwd()`, so it is run from the repo root.
 * The report file is not deleted or restored: the assertion is on whether the run
 * changed it.
 */
function snapshot(): string | null {
  const file = path.join(REPO_ROOT, REPORT);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

describe('check-codebase-consistency side effects (Plan 35 WP-03)', () => {
  it('does not write a report unless --write is passed', () => {
    const before = snapshot();
    const out = execFileSync(process.execPath, [TSX, SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(out).toContain('No report written');
    expect(snapshot()).toBe(before);
  });
});
