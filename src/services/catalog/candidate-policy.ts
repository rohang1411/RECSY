/**
 * Shared candidate selection policy for automated catalog refresh.
 *
 * Purpose: keep discovery/enrichment queues focused on released, phone-like,
 * mainstream devices first so incomplete or unreleased rows do not crowd out
 * useful catalog updates.
 */
import { brandPriorityRank, isMainstreamPriorityBrand } from './brand-priority';
import { normalizeIdentityText } from './identity';

export interface CatalogPriorityCandidate {
  readonly brand?: string | null;
  readonly model?: string | null;
  readonly title?: string | null;
  readonly launchDate?: string | null;
  readonly releaseDate?: string | null;
  readonly releasedAt?: string | null;
}

export function catalogReleaseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function catalogCandidateReleaseTimestamp(candidate: CatalogPriorityCandidate): number {
  return (
    catalogReleaseTimestamp(candidate.launchDate) ||
    catalogReleaseTimestamp(candidate.releaseDate) ||
    catalogReleaseTimestamp(candidate.releasedAt)
  );
}

export function isFutureCatalogDate(
  value: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const timestamp = catalogReleaseTimestamp(value);
  if (timestamp === 0) return false;
  return timestamp >= startOfNextUtcDay(now).getTime();
}

export function isReleasedCatalogCandidate(
  candidate: CatalogPriorityCandidate,
  now: Date = new Date(),
): boolean {
  return (
    !isFutureCatalogDate(candidate.launchDate, now) &&
    !isFutureCatalogDate(candidate.releaseDate, now) &&
    !isFutureCatalogDate(candidate.releasedAt, now)
  );
}

export function isWeakCatalogReleaseDate(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:exp|expected|rumou?red|upcoming|anticipated|planned)\b/.test(normalized);
}

export function compareCatalogPriorityThenNewest(
  a: CatalogPriorityCandidate,
  b: CatalogPriorityCandidate,
): number {
  const brandRank = brandPriorityRank(a.brand) - brandPriorityRank(b.brand);
  if (brandRank !== 0) return brandRank;

  const releaseRank = catalogCandidateReleaseTimestamp(b) - catalogCandidateReleaseTimestamp(a);
  if (releaseRank !== 0) return releaseRank;

  return catalogCandidateTitle(a).localeCompare(catalogCandidateTitle(b));
}

export function isMainstreamCatalogCandidate(candidate: CatalogPriorityCandidate): boolean {
  const brand = candidate.brand ?? inferBrandFromTitle(candidate.title ?? '');
  return isMainstreamPriorityBrand(brand);
}

export function isLikelyCatalogPhoneTitle(title: string): boolean {
  const trimmed = title.trim();
  return (
    !RAW_QID_TITLE_RE.test(trimmed) &&
    trimmed.length > 0 &&
    !SHOP_OR_COMMERCE_TITLE_RE.test(trimmed) &&
    !MARKETING_HEADLINE_RE.test(trimmed) &&
    !NON_PHONE_TITLE_RE.test(trimmed) &&
    !MULTI_PHONE_TITLE_RE.test(trimmed) &&
    !FAMILY_TITLE_RE.test(trimmed) &&
    !LEGACY_MODEL_OR_FEATURE_PHONE_RE.test(trimmed)
  );
}

export function catalogReleaseRetryAfter(
  value: string | null | undefined,
  now: Date = new Date(),
): Date {
  const timestamp = catalogReleaseTimestamp(value);
  if (timestamp === 0 || timestamp < now.getTime()) {
    return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  }
  return new Date(timestamp + 24 * 60 * 60 * 1000);
}

export function startOfNextUtcDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate() + 1));
}

function catalogCandidateTitle(candidate: CatalogPriorityCandidate): string {
  return [candidate.brand, candidate.model, candidate.title].filter(Boolean).join(' ');
}

function inferBrandFromTitle(title: string): string | null {
  const firstWord = title.trim().split(/\s+/)[0]?.toLowerCase();
  return firstWord || null;
}

const RAW_QID_TITLE_RE = /^Q\d+$/i;

const NON_PHONE_TITLE_RE =
  /\b(?:ipad|tablet|pad|etpad|acepad|iconia|watch|macbook|laptop|chromebook|earbuds|headphones|smart\s+tv)\b/i;

const MULTI_PHONE_TITLE_RE = /\s(?:and|&)\s/i;

const FAMILY_TITLE_RE =
  /\bseries\b|^(?:apple\s+)?iphone$|^(?:samsung\s+)?galaxy(?:\s+[aszmf])?$|^(?:google\s+)?pixel$|^(?:sony\s+)?xperia$|\b(?:smartphones|phones)\s*$|智能手机|手机/i;

const SHOP_OR_COMMERCE_TITLE_RE = /\b(?:shop|store|pre-?order|commerce|buy\s+now|cart|checkout)\b/i;

/** A page headline ("Switch to Fair: ..."), which no phone is named. */
const MARKETING_HEADLINE_RE = /:\s|\b(?:switch to|meet the|discover the|introducing)\b/i;

export function isCatalogRetryDue(retryAfter: Date | null | undefined, now = new Date()): boolean {
  return !retryAfter || retryAfter <= now;
}

export function catalogExactModelKey(brand: string, model: string): string {
  const normalizedBrand = normalizeIdentityText(brand);
  let normalizedModel = normalizeIdentityText(model);
  if (normalizedModel.startsWith(`${normalizedBrand} `))
    normalizedModel = normalizedModel.slice(normalizedBrand.length + 1);
  return `${normalizedBrand}:${normalizedModel}`;
}

export function compareCatalogEnrichmentFairness(
  a: CatalogPriorityCandidate & {
    readonly attempts: number;
    readonly lastDecisionAt?: Date | null;
  },
  b: CatalogPriorityCandidate & {
    readonly attempts: number;
    readonly lastDecisionAt?: Date | null;
  },
): number {
  return (
    a.attempts - b.attempts ||
    (a.lastDecisionAt?.getTime() ?? 0) - (b.lastDecisionAt?.getTime() ?? 0) ||
    compareCatalogPriorityThenNewest(a, b)
  );
}
const LEGACY_MODEL_OR_FEATURE_PHONE_RE =
  /\b(?:sgh|sch|sph|gt-[a-z0-9]+|sm-[a-z0-9]{3,}|corby|genoa|w2[0-9]|a100|s5\s+neo|stellar|j2\s+core|\d{4}\s*flip|kaios|feature\s*phone)\b/i;
