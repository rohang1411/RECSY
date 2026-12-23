/**
 * The requirements of a turn as removable constraints (Plan 35 WP-43).
 *
 * Contents: `listConstraints` and `dropConstraints`.
 *
 * Notes: used by both the "why not" explanation and the constraint chips, so the two always agree on what a
 * constraint is.
 *
 * Used by: `why-not.ts`, `turn-tools.ts`.
 */
import { detectPlatformPreferenceFromRequirements } from './requirements-merge';
import type { UserRequirements } from './requirements-schema';

export interface Constraint {
  /** Stable for one set of requirements; safe to send back from the client. */
  readonly id: string;
  /** Short text for a chip. */
  readonly chip: string;
  /** Completes "left out because of …". */
  readonly reason: string;
  readonly remove: (r: UserRequirements) => UserRequirements;
}

const namesPlatform = (r: UserRequirements, text: string) =>
  detectPlatformPreferenceFromRequirements({ ...r, must_haves: [text], use_cases: [] }) !== null;

export function listConstraints(r: UserRequirements): Constraint[] {
  const out: Constraint[] = [];
  const budget = r.budget_local ?? r.budget_usd;
  if (budget) {
    const currency = r.budget_local?.currency ?? 'USD';
    out.push({
      id: 'budget',
      chip: `Budget up to ${currency} ${budget.max.toLocaleString('en-US')}`,
      reason: 'your budget',
      remove: (x) => ({ ...x, budget_usd: null, budget_local: null }),
    });
  }
  if (r.brand_preference.disliked.length > 0) {
    out.push({
      id: 'brands',
      chip: `No ${r.brand_preference.disliked.join(', ')}`,
      reason: 'the brands you excluded',
      remove: (x) => ({ ...x, brand_preference: { ...x.brand_preference, disliked: [] } }),
    });
  }
  // The platform gate reads must-haves and use cases, so it is removed from both at once.
  const platform = detectPlatformPreferenceFromRequirements(r);
  if (platform) {
    const name = platform === 'ios' ? 'iPhone' : 'Android';
    out.push({
      id: 'platform',
      chip: `${name} only`,
      reason: `your ${name} preference`,
      remove: (x) => ({
        ...x,
        must_haves: x.must_haves.filter((m) => !namesPlatform(x, m)),
        use_cases: x.use_cases.filter((u) => !namesPlatform(x, u)),
      }),
    });
  }
  if (r.form_factor) {
    out.push({
      id: 'size',
      chip: 'Size and weight limits',
      reason: 'your size or weight limits',
      remove: (x) => ({ ...x, form_factor: undefined }),
    });
  }
  for (const must of r.must_haves.filter((m) => !namesPlatform(r, m))) {
    out.push({
      id: `must:${must}`,
      chip: must,
      reason: `“${must}”`,
      remove: (x) => ({ ...x, must_haves: x.must_haves.filter((m) => m !== must) }),
    });
  }
  for (const no of r.deal_breakers) {
    out.push({
      id: `no:${no}`,
      chip: `Not ${no}`,
      reason: `your deal-breaker “${no}”`,
      remove: (x) => ({ ...x, deal_breakers: x.deal_breakers.filter((d) => d !== no) }),
    });
  }
  return out;
}

/** Requirements without the constraints named in `ids`; unknown ids are ignored. */
export function dropConstraints(r: UserRequirements, ids: readonly string[]): UserRequirements {
  return listConstraints(r)
    .filter((c) => ids.includes(c.id))
    .reduce((acc, c) => c.remove(acc), r);
}
