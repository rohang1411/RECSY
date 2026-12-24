/**
 * Catalog spec projection.
 *
 * Purpose: convert normalized catalog claims into the strict `PhoneSpec` shape
 * consumed by browse, compare, recommender, and spec embeddings.
 *
 * Used by: future catalog promotion code and fixture tests.
 */
import { PhoneSpecSchema, type PhoneSpec } from '@/features/phones/schema';

export interface CatalogSpecProjectionInput {
  readonly display?: Partial<PhoneSpec['display']>;
  readonly chipset?: string;
  readonly processNm?: number;
  readonly ramGb?: number;
  readonly storageOptionsGb?: readonly number[];
  readonly rearCameras?: PhoneSpec['rear_cameras'];
  readonly rearCamerasComplete?: boolean;
  readonly frontCamera?: PhoneSpec['front_camera'];
  readonly batteryMah?: number;
  readonly charging?: Partial<PhoneSpec['charging']>;
  readonly weightG?: number;
  readonly dimensionsMm?: PhoneSpec['dimensions_mm'];
  readonly os?: string;
  readonly updatePolicy?: string;
  readonly connectivity?: Partial<PhoneSpec['connectivity']>;
  readonly ipRating?: string;
  readonly colors?: readonly string[];
  readonly foldable?: boolean;
  readonly highlights?: readonly string[];
}

export interface ProjectionResult {
  readonly ok: boolean;
  readonly spec?: PhoneSpec;
  readonly missing: readonly string[];
  readonly issues: readonly string[];
}

const REQUIRED_DISPLAY_FIELDS = ['size_in', 'resolution', 'refresh_rate_hz', 'panel_type'] as const;

export const CORE_SPEC_FIELDS = [
  'display.size_in',
  'display.resolution',
  'chipset',
  'ram_gb',
  'storage_options_gb',
  'battery_mah',
] as const;

export const SPEC_COMPLETENESS_PROMOTE_OK = 1.0;
export const SPEC_COMPLETENESS_ENRICH_THRESHOLD = 0.7;

/**
 * Missing required values stay missing. They are never estimated: a guessed battery or RAM figure is stored and
 * shown exactly like a real one.
 */
export function projectPhoneSpec(input: CatalogSpecProjectionInput): ProjectionResult {
  const missing = findMissingCoreFields(input);
  if (missing.length > 0) {
    return { ok: false, missing, issues: [] };
  }

  const candidate = {
    display: {
      size_in: input.display!.size_in,
      resolution: input.display!.resolution,
      refresh_rate_hz: input.display!.refresh_rate_hz,
      panel_type: input.display!.panel_type,
      peak_brightness_nits: input.display!.peak_brightness_nits,
      features: [...(input.display!.features ?? [])],
    },
    chipset: input.chipset,
    process_nm: input.processNm,
    ram_gb: input.ramGb,
    storage_options_gb: [...input.storageOptionsGb!],
    rear_cameras: input.rearCameras,
    rear_cameras_complete: input.rearCamerasComplete,
    front_camera: input.frontCamera,
    battery_mah: input.batteryMah,
    charging: {
      wired_w: input.charging?.wired_w,
      wireless_w: input.charging?.wireless_w,
      reverse_wireless_w: input.charging?.reverse_wireless_w,
    },
    weight_g: input.weightG,
    dimensions_mm: input.dimensionsMm,
    os: input.os,
    update_policy: input.updatePolicy,
    connectivity: {
      wifi: input.connectivity?.wifi,
      bluetooth: input.connectivity?.bluetooth,
      nfc: input.connectivity?.nfc,
      ir_blaster: input.connectivity?.ir_blaster,
      usb: input.connectivity?.usb,
      sim: input.connectivity?.sim,
      network_5g: input.connectivity?.network_5g,
      jack_3_5mm: input.connectivity?.jack_3_5mm,
      card_slot: input.connectivity?.card_slot,
    },
    ip_rating: input.ipRating,
    colors: [...(input.colors ?? [])],
    foldable: input.foldable ?? false,
    highlights: [...(input.highlights ?? [])],
  };

  const parsed = PhoneSpecSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      missing,
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  return { ok: true, spec: parsed.data, missing: [], issues: [] };
}

export function phoneSpecToCatalogProjectionInput(spec: PhoneSpec): CatalogSpecProjectionInput {
  return {
    display: spec.display,
    chipset: spec.chipset,
    processNm: spec.process_nm,
    ramGb: spec.ram_gb,
    storageOptionsGb: spec.storage_options_gb,
    rearCameras: spec.rear_cameras,
    rearCamerasComplete: spec.rear_cameras_complete,
    frontCamera: spec.front_camera,
    batteryMah: spec.battery_mah,
    charging: spec.charging,
    weightG: spec.weight_g,
    dimensionsMm: spec.dimensions_mm,
    os: spec.os,
    updatePolicy: spec.update_policy,
    connectivity: spec.connectivity,
    ipRating: spec.ip_rating,
    colors: spec.colors,
    foldable: spec.foldable,
    highlights: spec.highlights,
  };
}

export function findMissingCoreFields(input: CatalogSpecProjectionInput): string[] {
  const missing: string[] = [];
  if (input.display?.size_in == null) missing.push('display.size_in');
  if (!input.display?.resolution) missing.push('display.resolution');
  if (!input.chipset) missing.push('chipset');
  if (input.ramGb == null) missing.push('ram_gb');
  if (!input.storageOptionsGb || input.storageOptionsGb.length === 0) {
    missing.push('storage_options_gb');
  }
  if (input.batteryMah == null) missing.push('battery_mah');
  return missing;
}

/**
 * Clears what a language model cannot know from the text: that a camera list is complete, or that a phone lacks a
 * feature the source never mentions.
 */
export function dropUnstatedClaims(spec: PhoneSpec, sourceText: string): PhoneSpec {
  const connectivity = { ...spec.connectivity };
  if (connectivity.nfc === false && !/\b(?:no|without)\s+nfc\b/i.test(sourceText)) {
    delete connectivity.nfc;
  }
  if (connectivity.jack_3_5mm === false && !/(?:3\.5\s*mm|headphone|audio)/i.test(sourceText)) {
    delete connectivity.jack_3_5mm;
  }
  if (connectivity.card_slot === false && !/(?:card slot|microsd|memory card)/i.test(sourceText)) {
    delete connectivity.card_slot;
  }
  const charging = { ...spec.charging };
  if (charging.wireless_w === 0 && !/no wireless charging/i.test(sourceText)) {
    delete charging.wireless_w;
  }
  const out = { ...spec, connectivity, charging };
  delete out.rear_cameras_complete;
  return out;
}

const GROUPS = new Set(['display', 'charging', 'connectivity']);

const isUnknown = (value: unknown) =>
  value === undefined || value === null || (Array.isArray(value) && value.length === 0);

/**
 * A refreshed spec laid over the stored one, so a source that says nothing about a field does not erase it. A
 * camera list that is known to be complete is not replaced by one that is not.
 */
export function mergeKnownSpec(
  stored: Readonly<Record<string, unknown>>,
  incoming: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(incoming)) {
    if (isUnknown(value)) continue;
    if (GROUPS.has(key)) {
      const known = Object.entries(value as Record<string, unknown>).filter(
        ([, v]) => !isUnknown(v),
      );
      out[key] = { ...(stored[key] as object | undefined), ...Object.fromEntries(known) };
    } else {
      out[key] = value;
    }
  }
  if (stored.rear_cameras_complete === true && incoming.rear_cameras_complete !== true) {
    out.rear_cameras = stored.rear_cameras;
    out.rear_cameras_complete = true;
  }
  return out;
}

export function findMissingProjectionFields(input: CatalogSpecProjectionInput): string[] {
  const missing: string[] = [];
  for (const field of REQUIRED_DISPLAY_FIELDS) {
    if (input.display?.[field] == null) missing.push(`display.${field}`);
  }
  if (!input.chipset) missing.push('chipset');
  if (input.ramGb == null) missing.push('ram_gb');
  if (!input.storageOptionsGb || input.storageOptionsGb.length === 0) {
    missing.push('storage_options_gb');
  }
  if (!input.rearCameras || input.rearCameras.length === 0) missing.push('rear_cameras');
  if (!input.frontCamera) missing.push('front_camera');
  if (input.batteryMah == null) missing.push('battery_mah');
  if (input.charging?.wired_w == null) missing.push('charging.wired_w');
  if (input.charging?.wireless_w == null) missing.push('charging.wireless_w');
  if (input.weightG == null) missing.push('weight_g');
  if (!input.os) missing.push('os');
  if (!input.connectivity?.wifi) missing.push('connectivity.wifi');
  if (!input.connectivity?.bluetooth) missing.push('connectivity.bluetooth');
  if (input.connectivity?.nfc == null) missing.push('connectivity.nfc');
  return missing;
}

export function specCompleteness(input: CatalogSpecProjectionInput): number {
  const requiredCount = 17;
  const missing = findMissingProjectionFields(input).length;
  return Math.max(0, Math.min(1, (requiredCount - missing) / requiredCount));
}
