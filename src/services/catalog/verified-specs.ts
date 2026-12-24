/**
 * Sourced spec facts that override whatever a catalog extractor produced.
 *
 * Purpose: extractors guess. Series articles hand one model its sibling's values, and pages that do not mention a
 * feature used to be read as "the phone lacks it". `verified-specs.json` holds values a named source states, per
 * phone slug, and every catalog write applies them last, so a later refresh cannot bring the wrong value back.
 *
 * Contents: `verifiedEntry`, `applyVerifiedSpec`, `isArchivedSlug`, `VERIFIED_SLUGS`, `ARCHIVED_SLUGS`.
 *
 * Notes: every entry lists its sources. Add only what a source states; leave the rest out so it stays unknown.
 * `unset` removes a stored value that is known to be wrong when no correct one is available.
 *
 * Used by: `promote.ts`, `flagship-registry.ts`, `scripts/catalog-apply-verified.ts`.
 */
import { z } from 'zod';

import { ConnectivitySchema, RearCameraSchema } from '@/features/phones/schema';

import data from './verified-specs.json';

const positiveInt = z.number().int().positive();

/** A partial `PhoneSpec`. Strict, so a misspelled key fails loudly instead of being dropped. */
const VerifiedSpecSchema = z.strictObject({
  display: z
    .strictObject({
      size_in: z.number().positive().optional(),
      resolution: z.string().optional(),
      refresh_rate_hz: positiveInt.optional(),
      panel_type: z.string().optional(),
      peak_brightness_nits: positiveInt.optional(),
    })
    .optional(),
  chipset: z.string().optional(),
  ram_gb: positiveInt.optional(),
  storage_options_gb: z.array(positiveInt).min(1).optional(),
  rear_cameras: z.array(RearCameraSchema).min(1).optional(),
  rear_cameras_complete: z.boolean().optional(),
  battery_mah: positiveInt.optional(),
  charging: z
    .strictObject({
      wired_w: z.number().nonnegative().optional(),
      wireless_w: z.number().nonnegative().optional(),
    })
    .optional(),
  weight_g: z.number().positive().optional(),
  dimensions_mm: z
    .strictObject({ h: z.number().positive(), w: z.number().positive(), d: z.number().positive() })
    .optional(),
  os: z.string().optional(),
  connectivity: z.strictObject(ConnectivitySchema.shape).optional(),
  colors: z.array(z.string()).optional(),
  highlights: z.array(z.string()).optional(),
});

const VerifiedEntrySchema = z.strictObject({
  sources: z.array(z.url()).min(1),
  spec: VerifiedSpecSchema,
  unset: z.array(z.string()).optional(),
  brand: z.string().optional(),
  model: z.string().optional(),
  launchDate: z.iso.date().optional(),
  msrpUsd: z.number().positive().optional(),
  priceSource: z.url().optional(),
});

const VerifiedFileSchema = z.strictObject({
  checkedOn: z.iso.date(),
  /** Slugs that are not phones (or not real ones), with the reason. They are archived, never promoted. */
  archived: z.record(z.string(), z.string()),
  phones: z.record(z.string(), VerifiedEntrySchema),
});

export type VerifiedEntry = z.infer<typeof VerifiedEntrySchema>;

const file = VerifiedFileSchema.parse(data);

export const VERIFIED_SLUGS: readonly string[] = Object.keys(file.phones);
export const ARCHIVED_SLUGS: Readonly<Record<string, string>> = file.archived;

export function verifiedEntry(slug: string): VerifiedEntry | null {
  return Object.hasOwn(file.phones, slug) ? file.phones[slug]! : null;
}

export function isArchivedSlug(slug: string): boolean {
  return Object.hasOwn(file.archived, slug);
}

const MERGED_GROUPS = new Set(['display', 'charging', 'connectivity']);

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * The spec with the phone's verified facts applied. Groups (display, charging, connectivity) merge field by field;
 * everything else is replaced. A phone without facts is returned unchanged.
 */
export function applyVerifiedSpec(
  slug: string,
  spec: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const entry = verifiedEntry(slug);
  const out = structuredClone(spec) as Record<string, unknown>;
  if (!entry) return out;

  for (const path of entry.unset ?? []) {
    const [head, tail] = path.split('.') as [string, string | undefined];
    if (tail === undefined) delete out[head];
    else if (out[head] !== undefined) delete asRecord(out[head])[tail];
  }

  for (const [key, value] of Object.entries(entry.spec)) {
    if (value === undefined) continue;
    out[key] = MERGED_GROUPS.has(key)
      ? { ...asRecord(out[key]), ...structuredClone(asRecord(value)) }
      : structuredClone(value);
  }
  return out;
}
