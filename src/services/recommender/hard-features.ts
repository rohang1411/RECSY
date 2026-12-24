/**
 * Hardware feature classification and verification matrix (Plan 31 WP-02, tri-state in Plan 35 WP-26).
 *
 * Contents: `classifyHardFeature`, `featureStatus` (yes, no or unknown), `evaluatePhoneHardwareFeature`
 * (true only for yes), `passesVerifiedHardFeatures`, `assessHardFeatures`, `parseDealBreaker`.
 *
 * Notes: a missing spec value means "we do not know", not "the phone lacks it". An explicit spec value wins over
 * highlight text, and a camera list only proves there is no telephoto when `rear_cameras_complete` is set.
 * A must-have whose status is
 * unknown does not exclude the phone: it ranks below confirmed matches and is listed as unconfirmed so the page
 * can say "couldn't confirm wireless charging". Only a status of `no` excludes. Deal-breakers that name a known
 * feature go through the same matrix ("no headphone jack" excludes a phone that lacks one, a plain feature name
 * excludes a phone that has it); other deal-breakers fall back to substring matching and are reported as
 * unverified.
 */

import type { PhoneCatalogEntry } from './catalog';
import type { UserRequirements } from './requirements-schema';

export type RecognizedHardFeature =
  | 'platform'
  | 'nfc'
  | 'wireless_charging'
  | 'headphone_jack'
  | 'microsd_slot'
  | 'network_5g'
  | 'water_resistance'
  | 'esim'
  | 'telephoto_camera'
  | 'high_refresh_rate'
  | 'compact_size'
  | 'unknown';

export function classifyHardFeature(term: string): RecognizedHardFeature {
  const t = term.trim().toLowerCase();
  if (
    ['android', 'iphone', 'ios', 'apple'].includes(t) ||
    /\b(?:android|iphone|ios|apple)\b/i.test(t)
  ) {
    return 'platform';
  }
  if (
    ['nfc', 'contactless'].includes(t) ||
    /\b(?:nfc|contactless|google\s*pay|apple\s*pay)\b/i.test(t)
  ) {
    return 'nfc';
  }
  if (
    ['wireless charging', 'qi charging', 'wireless charge', 'wireless'].includes(t) ||
    /\b(?:wireless(?:[\s-]+charging)?|qi(?:\s*charging)?|magsafe|qi2)\b/i.test(t)
  ) {
    return 'wireless_charging';
  }
  if (
    ['headphone jack', '3.5mm', 'audio jack', '3.5mm jack'].includes(t) ||
    /\b(?:(?:3\.5\s*mm|headphone|audio)\s*(?:jack|port)?|3\.5mm)\b/i.test(t)
  ) {
    return 'headphone_jack';
  }
  if (
    ['microsd', 'sd card', 'expandable storage', 'card slot'].includes(t) ||
    /\b(?:micro[\s-]?sd(?:[\s-]*card)?|sd[\s-]*card|expandable[\s-]*storage|card[\s-]*slot)\b/i.test(
      t,
    )
  ) {
    return 'microsd_slot';
  }
  if (['5g', '5g support', 'sub-6'].includes(t) || /\b(?:5g|sub[\s-]*6)\b/i.test(t)) {
    return 'network_5g';
  }
  if (
    ['waterproof', 'water resistance', 'water resistant', 'ip68', 'ip67'].includes(t) ||
    /\b(?:water(?:proof|[\s-]*resist(?:ant|ance)?)|ip(?:6[789]|x[78]))\b/i.test(t)
  ) {
    return 'water_resistance';
  }
  if (['esim', 'dual sim with esim'].includes(t) || /\b(?:e[\s-]?sim|embedded\s+sim)\b/i.test(t)) {
    return 'esim';
  }
  if (
    ['telephoto', 'optical zoom', 'zoom lens', 'periscope'].includes(t) ||
    /\b(?:telephoto(?:[\s-]*camera)?|optical[\s-]*zoom|zoom[\s-]*lens|periscope)\b/i.test(t)
  ) {
    return 'telephoto_camera';
  }
  if (
    ['120hz', 'high refresh rate', '90hz', '144hz', 'smooth display'].includes(t) ||
    /\b(?:(?:90|120|144|165)[\s-]*hz|(?:high|smooth|fast)[\s-]*(?:refresh(?:[\s-]*rate)?|display))\b/i.test(
      t,
    )
  ) {
    return 'high_refresh_rate';
  }
  if (
    ['compact', 'small phone', 'one-handed', 'compact size'].includes(t) ||
    /\b(?:compact(?:[\s-]*size)?|small[\s-]*(?:phone|screen|display)|one[\s-]*handed)\b/i.test(t)
  ) {
    return 'compact_size';
  }
  return 'unknown';
}

/**
 * Returns any required must-have features that cannot be verified against the catalog schema.
 * Note: deal_breakers are negative preferences evaluated via text/tag matching, NOT unmodeled
 * hard conditions that trap the user in clarification loops.
 */
export function unsupportedHardFeatures(
  requirements: Pick<UserRequirements, 'must_haves' | 'deal_breakers'>,
): string[] {
  return requirements.must_haves.filter((term) => classifyHardFeature(term) === 'unknown');
}

export type FeatureStatus = 'yes' | 'no' | 'unknown';

const bool = (v: unknown): FeatureStatus => (v === true ? 'yes' : v === false ? 'no' : 'unknown');
const NEGATION = /\b(?:no|not|without|lacks?|lacking|missing)\b[^,;.]*$/i;

/** True when a highlight mentions the feature and does not deny it ("no headphone jack" is not a jack). */
const hits = (highlights: readonly string[] | undefined, re: RegExp) =>
  Boolean(
    highlights?.some((h) => {
      const match = re.exec(h);
      return match !== null && !NEGATION.test(h.slice(0, match.index));
    }),
  );

/** Chipsets that only shipped with a 5G modem. A launch year says nothing: 4G phones are still released. */
const FIVE_G_CHIPSET =
  /tensor|snapdragon\s*(?:[4678]s?\+?\s*(?:gen|elite)|480|690|695|750|765|768|778|780|782|865|870|888)|\ba(?:1[4-9]|2\d)\b|dimensity|exynos\s*(?:1[3-9]|2\d)\d{2}/i;

/**
 * Whether a phone has a feature, from its catalog spec. `unknown` when the spec does not say, so callers can tell
 * "confirmed missing" from "not recorded".
 */
export function featureStatus(
  entry: PhoneCatalogEntry,
  feature: RecognizedHardFeature,
): FeatureStatus {
  if (feature === 'platform') return 'yes'; // Evaluated by the OS gate in match.ts.
  if (feature === 'unknown') return 'unknown';
  const spec = entry.spec;
  if (!spec) return 'unknown';
  const conn = (spec.connectivity ?? {}) as Record<string, unknown>;

  switch (feature) {
    case 'nfc':
      return bool(conn.nfc);
    case 'wireless_charging': {
      const w = spec.charging?.wireless_w;
      if (w != null) return w > 0 ? 'yes' : 'no';
      return hits(spec.highlights, /\bwireless charging\b/i) ? 'yes' : 'unknown';
    }
    case 'headphone_jack':
      if (typeof conn.jack_3_5mm === 'boolean') return bool(conn.jack_3_5mm);
      return hits(spec.highlights, /\b(?:headphone jack|3\.5\s*mm)\b/i) ? 'yes' : 'unknown';
    case 'microsd_slot':
      if (typeof conn.card_slot === 'boolean') return bool(conn.card_slot);
      return hits(spec.highlights, /\b(?:microsd|card slot|expandable)\b/i) ? 'yes' : 'unknown';
    case 'network_5g': {
      if (conn.network_5g === false) return 'no';
      const positive =
        conn.network_5g === true ||
        /\b5g\b/i.test(entry.model) ||
        /\b5g\b/i.test(spec.chipset ?? '') ||
        /\b5g\b/i.test(entry.tagline ?? '') ||
        hits(spec.highlights, /\b5g\b/i) ||
        FIVE_G_CHIPSET.test(spec.chipset ?? '');
      return positive ? 'yes' : 'unknown';
    }
    case 'water_resistance': {
      if (spec.ip_rating) return /\b(?:ip6[789]|ipx[78])\b/i.test(spec.ip_rating) ? 'yes' : 'no';
      return hits(spec.highlights, /\b(?:water resistant|waterproof|ip6[789]|ipx[78])\b/i)
        ? 'yes'
        : 'unknown';
    }
    case 'esim': {
      const sim = spec.connectivity?.sim;
      if (
        (sim && /esim/i.test(sim)) ||
        hits(spec.highlights, /\besim\b/i) ||
        (entry.brand.toLowerCase() === 'apple' &&
          entry.launchDate != null &&
          entry.launchDate.getFullYear() >= 2022) ||
        (entry.brand.toLowerCase() === 'google' &&
          entry.launchDate != null &&
          entry.launchDate.getFullYear() >= 2021)
      )
        return 'yes';
      return sim ? 'no' : 'unknown';
    }
    case 'telephoto_camera': {
      if (!spec.rear_cameras || spec.rear_cameras.length === 0) return 'unknown';
      const zoomLens = spec.rear_cameras.some(
        (c) =>
          c.type === 'telephoto' ||
          c.type === 'periscope' ||
          (c.zoom && /\b(?:[2-9]|\d{2,})x\b/i.test(c.zoom)),
      );
      if (zoomLens) return 'yes';
      return spec.rear_cameras_complete ? 'no' : 'unknown';
    }
    case 'high_refresh_rate': {
      const hz = spec.display?.refresh_rate_hz;
      return hz == null ? 'unknown' : hz >= 90 ? 'yes' : 'no';
    }
    case 'compact_size': {
      const size = spec.display?.size_in;
      return size == null ? 'unknown' : size <= 6.2 ? 'yes' : 'no';
    }
    default:
      return 'unknown';
  }
}

/** True only when the spec confirms the feature. Unknown is not true; use `featureStatus` to tell it from no. */
export function evaluatePhoneHardwareFeature(
  entry: PhoneCatalogEntry,
  feature: RecognizedHardFeature,
): boolean {
  return featureStatus(entry, feature) === 'yes';
}

const ABSENCE_PREFIX = /^\s*(?:no|without|lacks?|lacking|missing|lack of|doesn'?t have)\s+/i;

/**
 * Reads a deal-breaker as a feature test. "no headphone jack" is a deal-breaker when the phone lacks the jack
 * (`absenceIsDealBreaker`); a bare "wireless charging" is a deal-breaker when the phone has it. Terms the matrix does
 * not recognize return `feature: 'unknown'`.
 */
export function parseDealBreaker(term: string): {
  feature: RecognizedHardFeature;
  absenceIsDealBreaker: boolean;
} {
  const absence = ABSENCE_PREFIX.test(term);
  const feature = classifyHardFeature(term.replace(ABSENCE_PREFIX, ''));
  return { feature, absenceIsDealBreaker: absence && feature !== 'unknown' };
}

export interface HardFeatureAssessment {
  /** False when a must-have is confirmed missing or a deal-breaker is confirmed present. */
  readonly passes: boolean;
  /** Must-haves the spec confirms. */
  readonly confirmed: readonly string[];
  /** Must-haves the spec does not say anything about; the phone stays in, ranked lower. */
  readonly unconfirmed: readonly string[];
  /** Recognized deal-breakers the spec cannot settle; the phone stays in. */
  readonly unverifiedDealBreakers: readonly string[];
  /** Deal-breakers the matrix does not recognize, to be checked by substring only. */
  readonly textDealBreakers: readonly string[];
  /** What excluded the phone, when `passes` is false. */
  readonly failed: readonly string[];
}

export function assessHardFeatures(
  entry: PhoneCatalogEntry,
  requirements: Pick<UserRequirements, 'must_haves' | 'deal_breakers'>,
): HardFeatureAssessment {
  const confirmed: string[] = [];
  const unconfirmed: string[] = [];
  const failed: string[] = [];
  const unverifiedDealBreakers: string[] = [];
  const textDealBreakers: string[] = [];

  for (const term of requirements.must_haves) {
    const feat = classifyHardFeature(term);
    if (feat === 'unknown') {
      failed.push(term); // Unrecognized must-haves are handled by the clarify path; they never pass here.
      continue;
    }
    const status = featureStatus(entry, feat);
    if (status === 'yes') confirmed.push(term);
    else if (status === 'unknown') unconfirmed.push(term);
    else failed.push(term);
  }

  for (const term of requirements.deal_breakers) {
    const { feature, absenceIsDealBreaker } = parseDealBreaker(term);
    // A platform deal-breaker ("iPhone") is a brand or OS exclusion, not a feature every phone has or lacks.
    if (feature === 'unknown' || feature === 'platform') {
      textDealBreakers.push(term);
      continue;
    }
    const status = featureStatus(entry, feature);
    if (status === 'unknown') unverifiedDealBreakers.push(term);
    else if ((status === 'yes') !== absenceIsDealBreaker) failed.push(`deal_breaker:${term}`);
  }

  return {
    passes: failed.length === 0,
    confirmed,
    unconfirmed,
    unverifiedDealBreakers,
    textDealBreakers,
    failed,
  };
}

export function passesVerifiedHardFeatures(
  entry: PhoneCatalogEntry,
  requirements: Pick<UserRequirements, 'must_haves' | 'deal_breakers'>,
): boolean {
  return assessHardFeatures(entry, requirements).passes;
}
