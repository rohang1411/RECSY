/**
 * Alias-based heuristic phone matching.
 *
 * Given a piece of text (video title, Reddit post title, article headline) and
 * a pool of known `phone_aliases`, find which phones are mentioned.
 *
 * Strategy:
 *   1. Normalise text to lowercase, collapse whitespace, strip most punctuation
 *      but keep `+` and digits intact (so "S25+" still matches).
 *   2. For each alias, check whether it appears as a word-boundary-safe
 *      substring of the normalised text.
 *   3. Collapse matches to one row per phone, keeping the longest matching
 *      alias (more specific beats more general: "Pixel 9 Pro XL" wins over
 *      "Pixel 9 Pro").
 *   4. Reject matches that name a different phone: the alias followed by a
 *      variant word ("iPhone 16" in "iPhone 16 Plus"), or an alias made only of
 *      numbers and variant words ("9 Pro") without its brand around it.
 *
 * When two or more DIFFERENT phones match, the caller is expected to invoke
 * the DisambiguatorAgent to pick the primary. When only one phone matches,
 * the heuristic alone is authoritative.
 */

export interface AliasRow {
  readonly phoneId: string;
  readonly slug: string;
  readonly alias: string;
  readonly priority: number;
}

export interface AliasMatch {
  readonly phoneId: string;
  readonly slug: string;
  /** The longest / highest-priority alias that hit. */
  readonly alias: string;
  readonly priority: number;
}

/** Lower-case + collapse whitespace, keep digits + `+`. */
export function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-') // unicode dashes → hyphen
    .replace(/[^a-z0-9+\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Word-boundary-aware substring match. We build a regex per alias but cache
 * the normalised alias string so callers matching many texts against the same
 * alias set don't pay repeated normalisation cost.
 */
function normaliseAlias(alias: string): string {
  return normaliseText(alias);
}

function boundaryRegex(normalisedAlias: string): RegExp {
  // Escape regex special chars; `+` must be literal.
  const escaped = normalisedAlias.replace(/[.*?^${}()|[\]\\]/g, '\\$&').replace(/\+/g, '\\+');
  // Surround with lookarounds so we match "s25 ultra" in "galaxy s25 ultra" but
  // not inside "s25ultra2" etc. We treat `-` and space as equivalent word
  // separators to handle "s25-ultra". Use a capturing group so we can read
  // the match position from `exec`.
  return new RegExp(`(?:^|[^a-z0-9+])(${escaped})(?=$|[^a-z0-9+])`, 'g');
}

/** Words that turn a model name into a different model when they follow it. */
const VARIANT_WORDS = new Set(
  'pro max plus ultra xl mini lite fe se fold flip edge air neo turbo'.split(' '),
);
/** Words a model name is built from that do not say whose it is. */
const GENERIC_WORDS = new Set([...VARIANT_WORDS, 'phone', 'gen', 'open', 'note', 'z']);
const MODEL_NUMBER = /^\d+[a-z]?\+?$/;

/** Names under which each brand's phones are written, keyed by the first part of the slug. */
const BRAND_WORDS: Record<string, readonly string[]> = {
  apple: ['apple', 'iphone'],
  asus: ['asus', 'rog', 'zenfone'],
  google: ['google', 'pixel'],
  motorola: ['motorola', 'moto'],
  nothing: ['nothing', 'cmf'],
  oneplus: ['oneplus', 'nord'],
  samsung: ['samsung', 'galaxy'],
  xiaomi: ['xiaomi', 'redmi', 'poco'],
};
/** A number right after one of these belongs to it, not to the phone the text is otherwise about. */
const NUMBER_OWNERS = new Set([
  ...Object.values(BRAND_WORDS).flat(),
  'android',
  'ios',
  'windows',
  'ui',
  'oxygenos',
  'note',
  'fairphone',
  'honor',
  'huawei',
  'infinix',
  'nubia',
  'oppo',
  'realme',
  'sony',
  'tecno',
  'vivo',
  'iqoo',
]);

/**
 * Whether an alias that is only numbers and variant words ("9 Pro") can mean this phone here. It needs the brand
 * somewhere in the text and no other name directly before it. A bare number ("11") never can.
 */
function genericAliasApplies(
  normAlias: string,
  slug: string,
  text: string,
  start: number,
): boolean {
  const words = normAlias.split(/[ -]/);
  if (words.some((word) => !GENERIC_WORDS.has(word) && !MODEL_NUMBER.test(word))) return true;
  if (words.every((word) => MODEL_NUMBER.test(word))) return false;
  const brand = slug.split('-')[0] ?? '';
  const own = BRAND_WORDS[brand] ?? [brand];
  if (!own.some((word) => new RegExp(`(?:^|[^a-z0-9])${word}(?![a-z])`).test(text))) return false;
  const before = text.slice(0, start).trim().split(' ').at(-1) ?? '';
  return own.includes(before) || !NUMBER_OWNERS.has(before);
}

export interface MatchOptions {
  /** Return at most this many distinct phones. Default 5. */
  readonly maxPhones?: number;
}

interface RawHit {
  row: AliasRow;
  normAlias: string;
  start: number;
  end: number;
}

/**
 * Returns one entry per distinct phone whose alias matched. Sorted by:
 *   1. longest alias first (specificity);
 *   2. then by `priority` desc (manual ordering);
 *   3. then by slug for stability.
 *
 * Longest-match-wins: if two aliases overlap in the text (e.g. "Galaxy S25"
 * inside "Galaxy S25 Ultra"), the shorter is suppressed. This prevents a
 * clean "S25 Ultra review" from looking like a comparison between S25 and
 * S25 Ultra.
 */
/**
 * One spelling per model name: "S26+" and "S26 Plus" are the same phone, and reviews drop "5G" freely
 * ("Galaxy A36 review" is about the Galaxy A36 5G).
 */
function canonicalModel(normalised: string): string {
  return normalised.replace(/(\d[a-z]?)\+/g, '$1 plus').replace(/ 5g(?![a-z0-9])/g, '');
}

export function matchAliases(
  text: string,
  aliases: readonly AliasRow[],
  opts: MatchOptions = {},
): AliasMatch[] {
  const normalised = canonicalModel(normaliseText(text));
  if (!normalised) return [];

  // Gather every hit (with position) for every alias.
  const hits: RawHit[] = [];
  for (const row of aliases) {
    const normAlias = canonicalModel(normaliseAlias(row.alias));
    if (!normAlias) continue;
    if (!normalised.includes(normAlias)) continue;
    const re = boundaryRegex(normAlias);
    let m: RegExpExecArray | null;
    while ((m = re.exec(normalised)) != null) {
      const capturedStart = m.index + m[0].indexOf(m[1]!);
      hits.push({
        row,
        normAlias,
        start: capturedStart,
        end: capturedStart + normAlias.length,
      });
      // Guard against zero-length loop (shouldn't happen, but safe).
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  if (hits.length === 0) return [];
  const named = hits.filter((h) =>
    genericAliasApplies(h.normAlias, h.row.slug, normalised, h.start),
  );

  // Suppress shorter hits that are fully contained in a longer hit from a
  // different phone. Sort by length desc so longer hits "claim" a span first.
  named.sort((a, b) => b.normAlias.length - a.normAlias.length);
  const claimed: RawHit[] = [];
  const suppressed = new Set<RawHit>();
  for (const h of named) {
    // If there's a strictly longer hit (different phone) whose span covers h,
    // suppress h. Same-phone hits are fine — they just confirm the match.
    const covered = claimed.find(
      (c) =>
        c.row.phoneId !== h.row.phoneId &&
        c.normAlias.length > h.normAlias.length &&
        c.start <= h.start &&
        c.end >= h.end,
    );
    if (covered) suppressed.add(h);
    else claimed.push(h);
  }

  // Map phoneId -> best surviving hit.
  const bestByPhone = new Map<string, RawHit>();
  for (const h of named) {
    if (suppressed.has(h)) continue;
    // Checked after suppression, so that "S25" inside a matched "S25 Ultra" is not judged on its own.
    const next = normalised.slice(h.end).trim().split(' ')[0] ?? '';
    if (VARIANT_WORDS.has(next)) continue;
    const prior = bestByPhone.get(h.row.phoneId);
    if (!prior) {
      bestByPhone.set(h.row.phoneId, h);
      continue;
    }
    if (
      h.normAlias.length > prior.normAlias.length ||
      (h.normAlias.length === prior.normAlias.length && h.row.priority > prior.row.priority)
    ) {
      bestByPhone.set(h.row.phoneId, h);
    }
  }

  const matches: AliasMatch[] = [...bestByPhone.values()].map((h) => ({
    phoneId: h.row.phoneId,
    slug: h.row.slug,
    alias: h.row.alias,
    priority: h.row.priority,
  }));

  matches.sort((a, b) => {
    const aLen = normaliseAlias(a.alias).length;
    const bLen = normaliseAlias(b.alias).length;
    if (aLen !== bLen) return bLen - aLen;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.slug.localeCompare(b.slug);
  });

  const limit = opts.maxPhones ?? 5;
  return matches.slice(0, limit);
}
