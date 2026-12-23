/**
 * Tests for the database alias loader and phone lookup.
 *
 * Contents: rows passed through, missing-table fallback, other errors rethrown, lookup miss.
 *
 * Notes: fake database.
 *
 * Used by: `pnpm test:ingest`.
 */
import { describe, expect, it } from 'vitest';

import type { Db } from '../writer';

import { makeDbAliasLoader, makeDbPhoneLookup } from './alias-loader';

const aliasDb = (result: () => Promise<unknown>) =>
  ({
    select: () => ({ from: () => ({ innerJoin: () => ({ where: result }) }) }),
  }) as unknown as Db;
const lookupDb = (rows: unknown[]) =>
  ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }),
  }) as unknown as Db;

describe('makeDbAliasLoader', () => {
  it('returns the alias rows', async () => {
    const rows = [{ phoneId: 'p', slug: 's', alias: 'S25U', priority: 1 }];
    await expect(makeDbAliasLoader(aliasDb(async () => rows))()).resolves.toEqual(rows);
  });

  it('continues with no aliases when the table is missing', async () => {
    const db = aliasDb(async () => {
      throw new Error('query failed', { cause: { code: '42P01' } });
    });
    await expect(makeDbAliasLoader(db)()).resolves.toEqual([]);
  });

  it('does not hide other errors', async () => {
    const db = aliasDb(async () => {
      throw new Error('connection reset');
    });
    await expect(makeDbAliasLoader(db)()).rejects.toThrow('connection reset');
  });
});

describe('makeDbPhoneLookup', () => {
  it('returns the phone or null', async () => {
    const entry = { id: '1', slug: 'a', brand: 'Acme', model: 'A' };
    await expect(makeDbPhoneLookup(lookupDb([entry]))('a')).resolves.toEqual(entry);
    await expect(makeDbPhoneLookup(lookupDb([]))('missing')).resolves.toBeNull();
  });
});
