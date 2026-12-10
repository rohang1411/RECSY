/**
 * Deterministic reading of GSMArena `[data-spec]` rows (Plan 35 WP-26).
 *
 * Contents: `parseGsmarenaRows`, `mergeGsmarenaSpecs`, types `GsmarenaRow`, `GsmarenaParsed`.
 *
 * Notes: the fields users filter on (battery, charging, display, NFC, headphone jack, card slot, IP rating, weight,
 * dimensions) are read with fixed rules from the row keys and values, so a model cannot invent them. A value the
 * page does not state is left out, never written as 0: for the recommender "not recorded" and "no" are different
 * (see `hard-features.ts`). Row keys follow GSMArena's page markup (`nfc`, `audiojack`, `memoryslot`, `weight`,
 * `dimensions`, `displaysize`, `displayresolution`, `displaytype`, `batdescription1`, `bodyother`, `build`); the
 * charging line is found by its text, not its key, because GSMArena names that row differently across layouts. The
 * rules are tested on fixtures written from that markup, so check them against a live page when the layout changes.
 * The model still reads what is left (chipset text, camera list, highlights).
 *
 * Used by: `src/services/catalog/adapters/gsmarena.ts`.
 */
import type { PhoneSpec } from '@/features/phones/schema';

export interface GsmarenaRow {
  readonly key: string | null;
  readonly value: string | undefined;
}

export interface GsmarenaParsed {
  readonly battery_mah?: number;
  readonly charging: { wired_w?: number; wireless_w?: number };
  readonly display: {
    size_in?: number;
    resolution?: string;
    refresh_rate_hz?: number;
    peak_brightness_nits?: number;
  };
  readonly weight_g?: number;
  readonly dimensions_mm?: { h: number; w: number; d: number };
  readonly ip_rating?: string;
  readonly connectivity: {
    nfc?: boolean;
    jack_3_5mm?: boolean;
    card_slot?: boolean;
    network_5g?: boolean;
  };
}

const num = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : undefined;
};

const yesNo = (v: string): boolean | undefined => {
  const t = v.trim().toLowerCase();
  if (/^yes\b/.test(t)) return true;
  if (/^no\b/.test(t)) return false;
  return undefined;
};

export function parseGsmarenaRows(rows: readonly GsmarenaRow[]): GsmarenaParsed {
  const byKey = new Map<string, string>();
  for (const r of rows) if (r.key && r.value) byKey.set(r.key.toLowerCase(), r.value);
  const get = (k: string) => byKey.get(k);
  const all = rows.map((r) => r.value ?? '');

  const out: {
    battery_mah?: number;
    charging: { wired_w?: number; wireless_w?: number };
    display: GsmarenaParsed['display'];
    weight_g?: number;
    dimensions_mm?: { h: number; w: number; d: number };
    ip_rating?: string;
    connectivity: GsmarenaParsed['connectivity'];
  } = { charging: {}, display: {}, connectivity: {} };

  const bat = get('batdescription1');
  const mah = bat?.match(/(\d{3,5})\s*mAh/i);
  if (mah) out.battery_mah = num(mah[1]);

  // Charging: GSMArena lists "45W wired, PD3.0 ..." and "15W wireless" as separate lines, without a stable key.
  for (const text of all) {
    const wired = text.match(/(\d+(?:\.\d+)?)\s*W\s*wired/i);
    if (wired && out.charging.wired_w === undefined) out.charging.wired_w = num(wired[1]);
    const wireless = text.match(/(\d+(?:\.\d+)?)\s*W\s*wireless/i);
    if (wireless && out.charging.wireless_w === undefined)
      out.charging.wireless_w = num(wireless[1]);
  }

  const size = get('displaysize')?.match(/(\d+(?:\.\d+)?)\s*inches/i);
  if (size) out.display.size_in = num(size[1]);
  const res = get('displayresolution')?.match(/(\d{3,4})\s*x\s*(\d{3,4})/i);
  if (res) out.display.resolution = `${res[1]}x${res[2]}`;
  const hz = (get('displaytype') ?? '').match(/(\d{2,3})\s*Hz/i);
  if (hz) out.display.refresh_rate_hz = num(hz[1]);
  for (const text of all) {
    const peak = text.match(/(\d{3,5})\s*nits\s*\(peak\)/i);
    if (peak) {
      out.display.peak_brightness_nits = num(peak[1]);
      break;
    }
  }

  const weight = get('weight')?.match(/(\d+(?:\.\d+)?)\s*g\b/i);
  if (weight) out.weight_g = num(weight[1]);

  const dims = get('dimensions')?.match(
    /(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm/i,
  );
  if (dims) out.dimensions_mm = { h: num(dims[1])!, w: num(dims[2])!, d: num(dims[3])! };

  for (const k of ['bodyother', 'build']) {
    const ip = get(k)?.match(/\bIP\s?(\d{2}|X\d)\b/i);
    if (ip) {
      out.ip_rating = `IP${ip[1]!.toUpperCase()}`;
      break;
    }
  }

  const nfc = get('nfc');
  if (nfc !== undefined) out.connectivity.nfc = yesNo(nfc);
  const jack = get('audiojack');
  if (jack !== undefined) out.connectivity.jack_3_5mm = yesNo(jack);
  const slot = get('memoryslot');
  if (slot !== undefined) out.connectivity.card_slot = !/^no\b/i.test(slot.trim());
  for (const [k, v] of byKey)
    if (k.startsWith('net') && /\b5G\b/i.test(v)) out.connectivity.network_5g = true;

  return out;
}

/**
 * Lays deterministic values over the model's extraction. A wireless or wired wattage of 0 that the page does not
 * support is removed, because the model fills gaps with 0 and 0 reads as "has none".
 */
export function mergeGsmarenaSpecs(llm: PhoneSpec, parsed: GsmarenaParsed): PhoneSpec {
  const charging = { ...llm.charging };
  if (charging.wireless_w === 0 && parsed.charging.wireless_w === undefined)
    delete charging.wireless_w;
  if (charging.wired_w === 0 && parsed.charging.wired_w === undefined) delete charging.wired_w;
  const connectivity = { ...llm.connectivity };
  for (const [k, v] of Object.entries(parsed.connectivity))
    if (v !== undefined) (connectivity as Record<string, unknown>)[k] = v;
  const display = { ...llm.display };
  for (const [k, v] of Object.entries(parsed.display))
    if (v !== undefined) (display as Record<string, unknown>)[k] = v;
  return {
    ...llm,
    battery_mah: parsed.battery_mah ?? llm.battery_mah,
    charging: { ...charging, ...parsed.charging },
    display,
    connectivity,
    weight_g: parsed.weight_g ?? llm.weight_g,
    dimensions_mm: parsed.dimensions_mm ?? llm.dimensions_mm,
    ip_rating: parsed.ip_rating ?? llm.ip_rating,
  };
}
