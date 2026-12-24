/**
 * Works out what a stored phone must change to match its verified facts.
 *
 * Purpose: facts are applied when a phone is written, but rows written earlier stay wrong until something corrects
 * them. `scripts/catalog-apply-verified.ts` runs this over every phone.
 *
 * Contents: `planVerifiedCorrection`, `StoredPhoneRow`, `VerifiedCorrection`.
 *
 * Notes: pure. Returns null when the row already matches, so running it again changes nothing.
 *
 * Used by: `scripts/catalog-apply-verified.ts`.
 */
import { isDeepStrictEqual } from 'node:util';

import { PhoneSpecSchema } from '@/features/phones/schema';

import { buildCanonicalKey } from './identity';
import { phoneSpecToCatalogProjectionInput, specCompleteness } from './spec-project';
import { applyVerifiedSpec, verifiedEntry } from './verified-specs';

export interface StoredPhoneRow {
  readonly slug: string;
  readonly brand: string;
  readonly model: string;
  readonly launchDate: Date | null;
  readonly msrpUsd: string | null;
  readonly specJson: Record<string, unknown>;
}

export interface VerifiedCorrection {
  /** What differs, for the dry-run report: spec paths and column names, never values. */
  readonly changed: readonly string[];
  readonly set: {
    specJson?: Record<string, unknown>;
    brand?: string;
    model?: string;
    launchDate?: Date;
    releasedAt?: Date;
    msrpUsd?: string;
    canonicalKey?: string;
    specCompleteness?: string;
    /** The embedding describes the old values; the backfill job writes a new one. */
    specEmbedding?: null;
  };
}

const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

function changedSpecPaths(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => !isDeepStrictEqual(before[key], after[key]));
}

export function planVerifiedCorrection(row: StoredPhoneRow): VerifiedCorrection | null {
  const facts = verifiedEntry(row.slug);
  if (!facts) return null;

  const spec = applyVerifiedSpec(row.slug, row.specJson);
  // Throws if the facts would leave a spec the app cannot read; nothing is written then.
  const parsed = PhoneSpecSchema.parse(spec);

  const set: VerifiedCorrection['set'] = {};
  const changed = changedSpecPaths(row.specJson, spec).map((key) => `spec.${key}`);
  if (changed.length > 0) {
    set.specJson = spec;
    set.specCompleteness = specCompleteness(phoneSpecToCatalogProjectionInput(parsed)).toFixed(2);
  }

  const brand = facts.brand ?? row.brand;
  const model = facts.model ?? row.model;
  if (brand !== row.brand) {
    set.brand = brand;
    changed.push('brand');
  }
  if (model !== row.model) {
    set.model = model;
    changed.push('model');
  }
  if (facts.launchDate && facts.launchDate !== day(row.launchDate)) {
    set.launchDate = new Date(facts.launchDate);
    set.releasedAt = new Date(facts.launchDate);
    changed.push('launchDate');
  }
  if (facts.msrpUsd !== undefined && Number(row.msrpUsd ?? NaN) !== facts.msrpUsd) {
    set.msrpUsd = facts.msrpUsd.toFixed(2);
    changed.push('msrpUsd');
  }
  if (changed.length === 0) return null;

  if (set.brand || set.model || set.launchDate) {
    set.canonicalKey = buildCanonicalKey({
      brand,
      model,
      launchDate: facts.launchDate ?? day(row.launchDate) ?? undefined,
    });
  }
  if (set.specJson || set.brand || set.model) set.specEmbedding = null;
  return { changed, set };
}
