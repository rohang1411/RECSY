/**
 * Unit tests for catalog PhoneSpec projection.
 *
 * Tests cover: successful projection into the strict `PhoneSpecSchema` and
 * missing-field reporting for incomplete discovery-only sources.
 */
import { describe, expect, it } from 'vitest';

import { PhoneSpecSchema } from '@/features/phones/schema';

import {
  findMissingCoreFields,
  dropUnstatedClaims,
  mergeKnownSpec,
  phoneSpecToCatalogProjectionInput,
  projectPhoneSpec,
  specCompleteness,
} from './spec-project';

const completeInput = {
  display: {
    size_in: 6.3,
    resolution: '2424x1080',
    refresh_rate_hz: 120,
    panel_type: 'OLED',
  },
  chipset: 'Tensor Test',
  ramGb: 8,
  storageOptionsGb: [128, 256],
  rearCameras: [{ type: 'main' as const, mp: 50, ois: true }],
  frontCamera: { mp: 12 },
  batteryMah: 5000,
  charging: { wired_w: 30, wireless_w: 15 },
  weightG: 190,
  os: 'Android',
  connectivity: { wifi: 'Wi-Fi 7', bluetooth: '5.3', nfc: true },
};

describe('projectPhoneSpec', () => {
  it('projects complete claims into a strict PhoneSpec', () => {
    const result = projectPhoneSpec(completeInput);
    expect(result.ok).toBe(true);
    expect(() => PhoneSpecSchema.parse(result.spec)).not.toThrow();
  });

  it('reports missing fields instead of inventing placeholders', () => {
    const result = projectPhoneSpec({ chipset: 'Unknown' });
    expect(result.ok).toBe(false);
    expect(result.missing).toContain('display.size_in');
    expect(result.missing).toContain('battery_mah');
  });

  it('accepts core specs while leaving enrichment fields optional', () => {
    const result = projectPhoneSpec({
      display: { size_in: 6.1, resolution: '1179x2556' },
      chipset: 'Apple A18',
      ramGb: 8,
      storageOptionsGb: [128, 256],
      batteryMah: 3561,
    });

    expect(result.ok).toBe(true);
    expect(() => PhoneSpecSchema.parse(result.spec)).not.toThrow();
    expect(result.spec?.rear_cameras).toBeUndefined();
    expect(result.spec?.os).toBeUndefined();
    expect(
      specCompleteness({
        display: { size_in: 6.1, resolution: '1179x2556' },
        chipset: 'Apple A18',
        ramGb: 8,
        storageOptionsGb: [128, 256],
        batteryMah: 3561,
      }),
    ).toBeLessThan(1);
  });

  it('reports only core gaps for promotion blocking', () => {
    const missing = findMissingCoreFields({
      display: { size_in: 6.1, resolution: '1179x2556' },
      chipset: 'Apple A18',
      ramGb: 8,
      storageOptionsGb: [128],
      batteryMah: 3561,
    });
    expect(missing).toEqual([]);
  });

  it('calculates completeness from required fields', () => {
    expect(specCompleteness(completeInput)).toBe(1);
    expect(specCompleteness({})).toBe(0);
  });

  it('round-trips an existing PhoneSpec through catalog projection input', () => {
    const projected = projectPhoneSpec(completeInput);
    expect(projected.ok).toBe(true);

    const roundTrip = projectPhoneSpec(phoneSpecToCatalogProjectionInput(projected.spec!));
    expect(roundTrip.ok).toBe(true);
    expect(roundTrip.spec).toEqual(PhoneSpecSchema.parse(projected.spec));
  });

  it('leaves unannounced battery and RAM missing instead of estimating them', () => {
    const result = projectPhoneSpec({
      display: { size_in: 6.9, resolution: '2868x1320' },
      chipset: 'Apple A20 Pro',
      storageOptionsGb: [256, 512, 1024],
    });
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(expect.arrayContaining(['battery_mah', 'ram_gb']));
  });

  it('keeps the jack, card slot and 5G values a source states', () => {
    const result = projectPhoneSpec({
      ...completeInput,
      connectivity: { jack_3_5mm: true, card_slot: false, network_5g: true },
    });
    expect(result.spec?.connectivity).toMatchObject({
      jack_3_5mm: true,
      card_slot: false,
      network_5g: true,
    });
  });
});

describe('mergeKnownSpec', () => {
  const stored = {
    battery_mah: 5000,
    connectivity: { jack_3_5mm: true, nfc: true },
    colors: ['Black'],
    rear_cameras: [
      { type: 'main', mp: 50 },
      { type: 'telephoto', mp: 10 },
    ],
    rear_cameras_complete: true,
  };

  it('does not erase a stored value the new source says nothing about', () => {
    const merged = mergeKnownSpec(stored, {
      battery_mah: 5100,
      connectivity: { nfc: undefined, wifi: 'Wi-Fi 7' },
      colors: [],
    });
    expect(merged.battery_mah).toBe(5100);
    expect(merged.connectivity).toEqual({ jack_3_5mm: true, nfc: true, wifi: 'Wi-Fi 7' });
    expect(merged.colors).toEqual(['Black']);
  });

  it('keeps a complete camera list over a partial one', () => {
    const merged = mergeKnownSpec(stored, { rear_cameras: [{ type: 'main', mp: 50 }] });
    expect(merged.rear_cameras).toEqual(stored.rear_cameras);
  });
});

describe('dropUnstatedClaims', () => {
  const spec = PhoneSpecSchema.parse({
    display: { size_in: 6.1, resolution: '1170x2532' },
    chipset: 'x',
    ram_gb: 8,
    storage_options_gb: [128],
    battery_mah: 4000,
    charging: { wireless_w: 0 },
    connectivity: { nfc: false, jack_3_5mm: false },
    rear_cameras_complete: true,
  });

  it('clears absences and completeness the source text does not support', () => {
    const out = dropUnstatedClaims(spec, 'display 6.1 in, 4000 mAh');
    expect(out.connectivity.nfc).toBeUndefined();
    expect(out.connectivity.jack_3_5mm).toBeUndefined();
    expect(out.charging.wireless_w).toBeUndefined();
    expect(out.rear_cameras_complete).toBeUndefined();
  });

  it('keeps an absence the source states', () => {
    const out = dropUnstatedClaims(spec, 'no NFC, no headphone jack, no wireless charging');
    expect(out.connectivity.nfc).toBe(false);
    expect(out.connectivity.jack_3_5mm).toBe(false);
    expect(out.charging.wireless_w).toBe(0);
  });
});
