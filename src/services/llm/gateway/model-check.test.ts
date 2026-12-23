/**
 * Tests for the served-model comparison.
 *
 * Contents: a missing id, a served id and an unreadable provider list.
 *
 * Notes: invented ids; no network.
 *
 * Used by: `pnpm test`.
 */
import { describe, expect, it } from 'vitest';

import { findUnservedModels } from './model-check';

describe('findUnservedModels', () => {
  it('flags a retired id once and keeps unreadable providers apart', () => {
    const report = findUnservedModels(
      [
        { providerId: 'a', model: 'kept' },
        { providerId: 'a', model: 'retired' },
        { providerId: 'a', model: 'retired' },
        { providerId: 'b', model: 'anything' },
      ],
      [
        { providerId: 'a', ids: ['kept'] },
        { providerId: 'b', ids: null },
      ],
    );
    expect(report).toEqual({ unserved: ['a:retired'], notChecked: ['b'] });
  });
});
