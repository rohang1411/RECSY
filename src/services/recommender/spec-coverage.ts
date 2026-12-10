/**
 * Spec coverage: how many catalog phones have each recognized feature known (Plan 35 WP-26).
 *
 * Contents: `computeSpecCoverage`, type `FeatureCoverage`.
 *
 * Notes: pure. For each feature of the verification matrix it counts phones whose spec says yes, says no, or says
 * nothing (`unknown`). A low known share means a must-have on that feature cannot exclude or confirm most phones,
 * so ranking leans on "couldn't confirm" for it. This is a census of the catalog, not a model measurement.
 *
 * Used by: `scripts/catalog-coverage.ts`.
 */
import type { PhoneCatalogEntry } from './catalog';
import { featureStatus, type RecognizedHardFeature } from './hard-features';

export const COVERAGE_FEATURES: readonly Exclude<RecognizedHardFeature, 'platform' | 'unknown'>[] =
  [
    'nfc',
    'wireless_charging',
    'headphone_jack',
    'microsd_slot',
    'network_5g',
    'water_resistance',
    'esim',
    'telephoto_camera',
    'high_refresh_rate',
    'compact_size',
  ];

export interface FeatureCoverage {
  readonly feature: string;
  readonly yes: number;
  readonly no: number;
  readonly unknown: number;
  readonly total: number;
  /** (yes + no) / total, or null for an empty catalog. */
  readonly knownShare: number | null;
}

export function computeSpecCoverage(catalog: readonly PhoneCatalogEntry[]): FeatureCoverage[] {
  return COVERAGE_FEATURES.map((feature) => {
    let yes = 0;
    let no = 0;
    let unknown = 0;
    for (const entry of catalog) {
      const s = featureStatus(entry, feature);
      if (s === 'yes') yes += 1;
      else if (s === 'no') no += 1;
      else unknown += 1;
    }
    const total = catalog.length;
    return {
      feature,
      yes,
      no,
      unknown,
      total,
      knownShare: total === 0 ? null : (yes + no) / total,
    };
  });
}
