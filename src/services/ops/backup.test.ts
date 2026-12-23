/**
 * Unit tests for backup ordering and the restore target guard.
 *
 * Contents: `orderByDependency`, `databaseIdentity`, `assertScratchTarget`.
 * Notes: no database. The round trip is in `test/db/backup.sql.test.ts`.
 * Used by: `pnpm test`.
 */
import { describe, expect, it } from 'vitest';

import { assertScratchTarget, orderByDependency } from './backup';

describe('orderByDependency', () => {
  it('puts parents before children and tolerates self references', () => {
    const order = orderByDependency(
      ['chunks', 'sources', 'phones'],
      [
        { table: 'chunks', references: 'sources' },
        { table: 'sources', references: 'phones' },
        { table: 'phones', references: 'phones' },
      ],
    );
    expect(order).toEqual(['phones', 'sources', 'chunks']);
  });

  it('still returns every table when there is a cycle', () => {
    const order = orderByDependency(
      ['a', 'b'],
      [
        { table: 'a', references: 'b' },
        { table: 'b', references: 'a' },
      ],
    );
    expect(order).toEqual(['a', 'b']);
  });
});

describe('assertScratchTarget', () => {
  const app = 'postgresql://postgres.abcd1234:pw@aws-0-eu.pooler.supabase.com:6543/postgres';

  it('refuses the app database through any host name', () => {
    const direct = 'postgresql://postgres:pw@db.abcd1234.supabase.co:5432/postgres';
    expect(() => assertScratchTarget(direct, app)).toThrow('same database');
    expect(() => assertScratchTarget(app, app)).toThrow('same database');
    expect(() => assertScratchTarget(undefined, app)).toThrow('RESTORE_DATABASE_URL');
  });

  it('accepts another project or another local database', () => {
    const scratch = 'postgresql://postgres.zzzz9999:pw@aws-0-eu.pooler.supabase.com:6543/postgres';
    expect(assertScratchTarget(scratch, app)).toBe(scratch);
    expect(
      assertScratchTarget('postgresql://u:p@localhost/scratch', 'postgresql://u:p@localhost/recsy'),
    ).toContain('scratch');
  });
});
