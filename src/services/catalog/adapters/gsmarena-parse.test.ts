/**
 * Tests for the deterministic GSMArena row parser.
 *
 * Contents: each parsed field on fixture rows, "not stated" handling and the merge with a model extraction.
 *
 * Notes: Plan 35 WP-26. Fixture rows are written from GSMArena's `[data-spec]` markup; no network.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import type { PhoneSpec } from '@/features/phones/schema';

import { mergeGsmarenaSpecs, parseGsmarenaRows } from './gsmarena-parse';

const rows = [
  { key: 'displaytype', value: 'LTPO AMOLED, 120Hz, HDR10+, 2600 nits (peak)' },
  { key: 'displaysize', value: '6.7 inches, 110.2 cm2 (~88.6% screen-to-body ratio)' },
  { key: 'displayresolution', value: '1440 x 3120 pixels, 19.5:9 ratio (~513 ppi density)' },
  { key: 'weight', value: '221 g (7.80 oz)' },
  { key: 'dimensions', value: '162.8 x 77.6 x 8.9 mm (6.41 x 3.06 x 0.35 in)' },
  { key: 'bodyother', value: 'IP68 dust/water resistant (up to 1.5m for 30 min)' },
  { key: 'nfc', value: 'Yes' },
  { key: 'audiojack', value: 'No' },
  { key: 'memoryslot', value: 'No' },
  { key: 'batdescription1', value: 'Li-Ion 5000 mAh, non-removable' },
  { key: 'misc', value: '45W wired, PD3.0, 65% in 30 min' },
  { key: 'misc2', value: '15W wireless' },
  { key: 'nettech', value: 'GSM / HSPA / LTE / 5G' },
];

describe('parseGsmarenaRows', () => {
  const p = parseGsmarenaRows(rows);

  it('reads the fields users filter on', () => {
    expect(p.battery_mah).toBe(5000);
    expect(p.charging).toEqual({ wired_w: 45, wireless_w: 15 });
    expect(p.display).toEqual({
      size_in: 6.7,
      resolution: '1440x3120',
      refresh_rate_hz: 120,
      peak_brightness_nits: 2600,
    });
    expect(p.weight_g).toBe(221);
    expect(p.dimensions_mm).toEqual({ h: 162.8, w: 77.6, d: 8.9 });
    expect(p.ip_rating).toBe('IP68');
    expect(p.connectivity).toEqual({
      nfc: true,
      jack_3_5mm: false,
      card_slot: false,
      network_5g: true,
    });
  });

  it('leaves out what the page does not state instead of writing 0 or false', () => {
    const q = parseGsmarenaRows([{ key: 'weight', value: '190 g' }]);
    expect(q.weight_g).toBe(190);
    expect(q.charging).toEqual({});
    expect(q.connectivity).toEqual({});
    expect(q.ip_rating).toBeUndefined();
    expect(q.battery_mah).toBeUndefined();
  });

  it('treats a card slot name as yes and ignores rows without a value', () => {
    const q = parseGsmarenaRows([
      { key: 'memoryslot', value: 'microSDXC' },
      { key: 'nfc', value: undefined },
    ]);
    expect(q.connectivity).toEqual({ card_slot: true });
  });
});

describe('mergeGsmarenaSpecs', () => {
  const llm = {
    display: { size_in: 6.5, resolution: '1080x2400', features: [] },
    chipset: 'Test',
    ram_gb: 8,
    storage_options_gb: [128],
    battery_mah: 4800,
    charging: { wired_w: 30, wireless_w: 0 },
    connectivity: { nfc: false },
    colors: [],
    foldable: false,
    highlights: [],
  } as unknown as PhoneSpec;

  it('lets parsed values win over the model', () => {
    const out = mergeGsmarenaSpecs(llm, parseGsmarenaRows(rows));
    expect(out.battery_mah).toBe(5000);
    expect(out.charging).toEqual({ wired_w: 45, wireless_w: 15 });
    expect(out.connectivity.nfc).toBe(true);
    expect(out.display.size_in).toBe(6.7);
    expect(out.ip_rating).toBe('IP68');
  });

  it('drops a wattage of 0 the page does not support', () => {
    const out = mergeGsmarenaSpecs(llm, parseGsmarenaRows([{ key: 'weight', value: '190 g' }]));
    expect(out.charging.wireless_w).toBeUndefined();
    expect(out.charging.wired_w).toBe(30);
    expect(out.weight_g).toBe(190);
  });
});
