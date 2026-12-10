/**
 * Tests for chunk quarantine (Plan 35 WP-27).
 *
 * Contents: the metadata flag, the manual override and the reviewed static list.
 * Used by: vitest.
 */
import { describe, expect, it } from 'vitest';
import { isQuarantined, quarantinedChunkIds } from './source-quality';

describe('isQuarantined', () => {
  it('keeps an ordinary chunk', () => {
    expect(isQuarantined({ chunkId: 'c-1' })).toBe(false);
    expect(isQuarantined({ chunkId: 'c-1', metadata: { sponsored: true } })).toBe(false);
  });

  it('excludes a chunk flagged in its metadata', () => {
    expect(isQuarantined({ chunkId: 'c-1', metadata: { quarantined: true } })).toBe(true);
  });

  it('lets a reviewer clear the flag', () => {
    expect(
      isQuarantined({ chunkId: 'c-1', metadata: { quarantined: true, quarantineCleared: true } }),
    ).toBe(false);
  });

  it('still excludes chunks on the reviewed list', () => {
    const first = [...quarantinedChunkIds][0];
    if (first) expect(isQuarantined({ chunkId: first })).toBe(true);
  });
});
