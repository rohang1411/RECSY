/**
 * Salient-term OR query for full-text search (Plan 35 WP-21).
 *
 * Contents: `buildFtsQuery`, `synonymGroups`, `FtsQuery`.
 *
 * Notes: `websearch_to_tsquery` ANDs every word of a natural-language question, so a question with one term the
 * chunk lacks returns nothing, and phone brand and model tokens match every chunk of the phone. This builder
 * keeps 2 to 6 salient words (question words, stop words and the phone's own brand and model tokens removed;
 * words with digits such as `5000mah`, `ip68` or `120hz` first), joins them with OR, gives spec-like tokens
 * prefix matching, and returns domain synonyms as a separate lower-weight group (the caller ranks the main group
 * at full weight and the synonym group at a fraction). Output uses `to_tsquery` syntax over letters and digits
 * only, so it cannot be malformed by user input. An empty result means "no usable terms": the caller falls back
 * to the trigram path. Whether this beats the legacy query is decided by the WP-11 harness, not assumed.
 *
 * Used by: `src/services/retrieval/fts.ts` (flag `RETRIEVAL_FTS_REWRITE`).
 */
import { SMARTPHONE_DOMAIN_SYNONYMS } from './synonyms';

export interface FtsQuery {
  /** Salient terms, in priority order. */
  readonly terms: readonly string[];
  /** `to_tsquery('english', ...)` text for the main group, or '' when there are no terms. */
  readonly main: string;
  /** Same for the synonym group, or '' when there is none. */
  readonly synonyms: string;
}

const MAX_TERMS = 6;

const STOP = new Set(
  (
    'a an and are as at be but by can could do does for from has have how i if in is it its just me my of on or ' +
    'our so than that the their them then there these they this to us was we were what when where which who whom ' +
    'whose why will with would you your about any some very really also more most much many should tell good best ' +
    'better phone phones device mobile smartphone get got need want like see know please thanks am one ones thing things'
  ).split(' '),
);

const QUESTION = new Set(['what', 'which', 'how', 'why', 'does', 'is', 'can', 'will', 'should']);

const clean = (w: string) => w.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** A token that looks like a spec: has a digit (5000mah, ip68, 120hz, a18) and is short enough to be one. */
const isSpecToken = (w: string) => /\d/.test(w) && w.length <= 12;

/** Domain synonym groups whose key appears in the query, each as single words or phrases. */
export function synonymGroups(query: string): string[][] {
  const text = query.toLowerCase();
  const words = new Set(text.split(/[^a-z0-9]+/).filter(Boolean));
  const groups: string[][] = [];
  for (const [key, syns] of Object.entries(SMARTPHONE_DOMAIN_SYNONYMS)) {
    if (!words.has(key)) continue;
    groups.push(syns.slice(0, 3).filter((s) => !text.includes(s)));
  }
  return groups.filter((g) => g.length > 0);
}

function termToTsquery(term: string): string {
  return isSpecToken(term) ? `${term}:*` : term;
}

function phraseToTsquery(phrase: string): string {
  const parts = phrase
    .split(/[^a-zA-Z0-9]+/)
    .map(clean)
    .filter(Boolean);
  return parts.length > 1 ? `(${parts.join(' <-> ')})` : (parts[0] ?? '');
}

/**
 * Build the OR query. `excludeTokens` are the phone's brand and model words (lowercase letters and digits);
 * they are dropped from the main group because every chunk of the phone is already about that phone.
 */
export function buildFtsQuery(query: string, excludeTokens: readonly string[] = []): FtsQuery {
  const exclude = new Set(excludeTokens.map(clean).filter(Boolean));
  const seen = new Set<string>();
  const candidates: { w: string; i: number }[] = [];
  query
    .split(/\s+/)
    .map(clean)
    .forEach((w, i) => {
      if (w.length < 2 || STOP.has(w) || QUESTION.has(w) || exclude.has(w) || seen.has(w)) return;
      seen.add(w);
      candidates.push({ w, i });
    });
  const ranked = candidates.sort((a, b) => {
    const sa = isSpecToken(a.w) ? 0 : 1;
    const sb = isSpecToken(b.w) ? 0 : 1;
    if (sa !== sb) return sa - sb;
    if (b.w.length !== a.w.length) return b.w.length - a.w.length;
    return a.i - b.i;
  });
  const terms = ranked.slice(0, MAX_TERMS).map((c) => c.w);
  const main = terms.map(termToTsquery).join(' | ');
  const synonyms = [
    ...new Set(
      synonymGroups(query)
        .flat()
        .map(phraseToTsquery)
        .filter((s) => s !== '' && !terms.includes(s)),
    ),
  ].join(' | ');
  return { terms, main, synonyms };
}
