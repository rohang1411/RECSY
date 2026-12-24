/**
 * Tests for the shared free-text spec readers.
 *
 * Purpose: camera roles come from the words next to each camera, never from its position.
 */
import { describe, expect, it } from 'vitest';

import { parseOsName, parseRearCameraList, parseWifiGeneration } from './spec-text';

describe('parseRearCameraList', () => {
  it('reads the stated roles', () => {
    expect(parseRearCameraList('50MP main, 12MP ultrawide, 10MP telephoto.')).toEqual([
      { type: 'main', mp: 50 },
      { type: 'ultrawide', mp: 12 },
      { type: 'telephoto', mp: 10 },
    ]);
  });

  it('leaves out cameras whose role is not stated', () => {
    expect(parseRearCameraList('200MP + 50MP + 10MP')).toEqual([{ type: 'main', mp: 200 }]);
  });

  it('never counts the front camera', () => {
    expect(parseRearCameraList('50 MP with OIS, 12 MP front camera')).toEqual([
      { type: 'main', mp: 50, ois: true },
    ]);
  });
});

describe('name readers', () => {
  it('reads a Wi-Fi generation, not the digits of 802.11', () => {
    expect(parseWifiGeneration('Wi-Fi 802.11 a/b/g/n/ac')).toBeUndefined();
    expect(parseWifiGeneration('Wi-Fi 6E, Bluetooth 5.3')).toBe('Wi-Fi 6E');
  });

  it('takes the first versioned OS from an upgrade history', () => {
    expect(parseOsName('Original: Android 14 with One UI 6.1 Current: Android 16')).toBe(
      'Android 14 with One UI 6.1',
    );
  });
});
