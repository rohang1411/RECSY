import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  checkAll,
  checkChanges,
  lineLooksLikeMetric,
  parseAddedLines,
  validateRunRecord,
} from './check-metric-provenance';

// Built from parts so this test file does not itself contain a loop-index hit pattern.
const LOOP_HIT = ['const hit = i', '%', '50', '<', '44;'].join(' ');

let root: string;

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' });
}
function write(rel: string, content: string): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}
function commitAll(msg: string): void {
  git('add', '-A');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', msg);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'metric-prov-'));
  git('init', '-q', '-b', 'master');
  write('docs/a.md', '# Notes\n\nNo numbers here.\n');
  commitAll('base');
  git('checkout', '-q', '-b', 'feature');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('lineLooksLikeMetric', () => {
  it.each([
    'Recall@8 0.91',
    'p95 latency was 120',
    'accuracy: 93',
    'It is 40 ms faster',
    'a 21% lift',
    'nDCG@3 0.8',
  ])('flags %s', (text) => {
    expect(lineLooksLikeMetric(text)).toBe(true);
  });

  it.each(['No numbers here.', 'Step 3 of the plan', 'See section 4.2'])('ignores %s', (text) => {
    expect(lineLooksLikeMetric(text)).toBe(false);
  });
});

describe('PR-style check on added lines', () => {
  it('fails when a doc adds a metric without a run reference', () => {
    write('docs/a.md', '# Notes\n\nNo numbers here.\n\nRecall@8 0.91 on the golden set.\n');
    commitAll('add metric');
    const v = checkChanges(root, 'master');
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ file: 'docs/a.md', rule: 'doc-metric-without-run', line: 5 });
  });

  it('passes when the same line cites an existing, valid run record', () => {
    write(
      'eval-runs/2026-12-20-retrieval-ab12.json',
      JSON.stringify({
        runId: '2026-12-20-retrieval-ab12',
        gitSha: 'abc',
        datasetHash: 'def',
        n: 300,
        metrics: { recallAt8: 0.91 },
        timestamp: '2026-12-20T00:00:00Z',
      }),
    );
    write(
      'docs/a.md',
      '# Notes\n\nNo numbers here.\n\nRecall@8 0.91 on the golden set [run:2026-12-20-retrieval-ab12].\n',
    );
    commitAll('add measured metric');
    expect(checkChanges(root, 'master')).toEqual([]);
  });

  it('fails when the cited run record does not exist', () => {
    write('docs/a.md', '# Notes\n\nRecall@8 0.91 [run:missing-run].\n');
    commitAll('cite missing run');
    const v = checkChanges(root, 'master');
    expect(v.map((x) => x.rule)).toEqual(['invalid-run-record']);
  });

  it('fails when the run record exists but lacks required fields', () => {
    write('eval-runs/thin.json', JSON.stringify({ runId: 'thin' }));
    write('docs/a.md', '# Notes\n\nRecall@8 0.91 [run:thin].\n');
    commitAll('thin run');
    expect(validateRunRecord(root, 'thin')).toMatch(/missing: gitSha/);
    expect(checkChanges(root, 'master').map((x) => x.rule)).toEqual(['invalid-run-record']);
  });

  it('accepts a reviewer-visible not-a-metric marker on the same or previous line', () => {
    write(
      'docs/a.md',
      '# Notes\n\nSee step 40% done <!-- not-a-metric -->\n<!-- not-a-metric -->\nVersion bump of 3%.\n',
    );
    commitAll('markers');
    expect(checkChanges(root, 'master')).toEqual([]);
  });

  it('skips files that declare themselves as quoting external numbers or estimates', () => {
    write('docs/plan.md', '<!-- not-a-metric:file -->\n# Plan\n\nExpected gain 40%.\n');
    commitAll('plan');
    expect(checkChanges(root, 'master')).toEqual([]);
  });

  it('does not flag metric-looking lines that already existed on the base branch', () => {
    git('checkout', '-q', 'master');
    write('docs/old.md', 'Old claim: 99% accuracy.\n');
    commitAll('old claim');
    git('checkout', '-q', 'feature');
    git('rebase', '-q', 'master');
    write('docs/new.md', 'Nothing numeric.\n');
    commitAll('new doc');
    expect(checkChanges(root, 'master')).toEqual([]);
  });

  it('does not re-flag a line that this change only moves to another file', () => {
    git('checkout', '-q', 'master');
    write('docs/big.md', 'Legacy claim: 99% accuracy.\n');
    commitAll('legacy claim');
    git('checkout', '-q', 'feature');
    git('rebase', '-q', 'master');
    write('docs/big.md', 'Moved.\n');
    write('docs/moved.md', 'Legacy claim: 99% accuracy.\n');
    commitAll('move the line');
    expect(checkChanges(root, 'master')).toEqual([]);
  });

  it('still flags a line that is changed while it is moved', () => {
    git('checkout', '-q', 'master');
    write('docs/big.md', 'Legacy claim: 99% accuracy.\n');
    commitAll('legacy claim');
    git('checkout', '-q', 'feature');
    git('rebase', '-q', 'master');
    write('docs/big.md', 'Moved.\n');
    write('docs/moved.md', 'Legacy claim: 99.5% accuracy.\n');
    commitAll('move and change the line');
    expect(checkChanges(root, 'master').map((v) => v.rule)).toEqual(['doc-metric-without-run']);
  });

  it('treats a line with repaired garbled characters as the same moved line', () => {
    git('checkout', '-q', 'master');
    write('docs/big.md', 'Speed \u00e2\u20ac\u201d 99% accuracy.\n');
    commitAll('garbled claim');
    git('checkout', '-q', 'feature');
    git('rebase', '-q', 'master');
    write('docs/big.md', 'Moved.\n');
    write('docs/moved.md', 'Speed \u2014 99% accuracy.\n');
    commitAll('move and repair encoding');
    expect(checkChanges(root, 'master')).toEqual([]);
  });

  it('fails on loop-index hit generation and metric literals in code', () => {
    write(
      'src/services/eval/fake.ts',
      `export const f = (i: number) => {\n  ${LOOP_HIT}\n  return { primaryMetricValue: 0.5, hit };\n};\n`,
    );
    commitAll('fake runner');
    const v = checkChanges(root, 'master');
    expect(v.map((x) => x.rule).sort()).toEqual(['loop-index-hit', 'metric-literal']);
  });

  it('allows metric literals inside tests', () => {
    write('src/services/eval/ok.test.ts', 'expect(x).toEqual({ primaryMetricValue: 0.5 });\n');
    commitAll('test literal');
    expect(checkChanges(root, 'master')).toEqual([]);
  });
});

describe('--all mode', () => {
  it('reports existing violations across tracked files', () => {
    write('docs/b.md', 'Claim: 88% recall.\n');
    write('src/x.ts', `${LOOP_HIT}\n`);
    commitAll('existing');
    const v = checkAll(root);
    expect(v.map((x) => x.file).sort()).toEqual(['docs/b.md', 'src/x.ts']);
  });
});

describe('parseAddedLines', () => {
  it('maps added lines to new-file line numbers', () => {
    const diff = [
      'diff --git a/x.md b/x.md',
      '--- a/x.md',
      '+++ b/x.md',
      '@@ -3,0 +4,2 @@',
      '+one',
      '+two',
    ].join('\n');
    expect(parseAddedLines(diff).get('x.md')).toEqual([
      { n: 4, text: 'one' },
      { n: 5, text: 'two' },
    ]);
  });
});
