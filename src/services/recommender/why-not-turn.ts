/**
 * Answers "why not X?" for one stored recommendation turn (Plan 35 WP-43).
 *
 * Contents: `whyNotForTurn`.
 *
 * Notes: the turn must belong to the caller. No LLM call and no quota charge. It re-ranks against the current
 * catalog of the caller's region.
 *
 * Used by: `src/app/api/recommend/why-not/route.ts`.
 */
import { sql } from 'drizzle-orm';

import { loadExchangeRates } from '@/services/catalog/exchange-rates';
import type { AppQueryDb } from '@/services/db/client';

import { getCachedAspectDefinitions } from './aspect-definitions-cache';
import { getCachedRecommendationCatalog } from './catalog-cache';
import type { UserRequirements } from './requirements-schema';
import { buildDefaultAspectWeights } from './run-recommendation';
import { buildOwnerPredicate, type SessionOwner } from './sessions/owner';
import { explainWhyNot, findPhoneByName, formatWhyNot } from './why-not';

export interface WhyNotTurnInput {
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly phone: string;
  readonly regionCode: string;
}

/** `null` when the turn does not exist, is not the caller's, or has no picks to compare against. */
export async function whyNotForTurn(
  db: AppQueryDb,
  owner: SessionOwner,
  input: WhyNotTurnInput,
): Promise<string | null> {
  const rows = (await db.execute(sql`
    SELECT t.extracted_requirements AS requirements, t.candidate_phone_ids AS "pickIds"
      FROM recommendation_turns t
      JOIN recommendation_sessions s ON s.id = t.session_id
     WHERE s.id = ${input.sessionId}::uuid
       AND t.turn_index = ${input.turnIndex}
       AND s.status IN ('active', 'archived')
       AND ${buildOwnerPredicate(owner, 's')}
  `)) as unknown as { requirements: UserRequirements | null; pickIds: string[] }[];
  const turn = rows[0];
  const requirements = turn?.requirements;
  if (!turn || !requirements?.brand_preference || turn.pickIds.length === 0) return null;

  const [catalog, definitions, exchangeRates] = await Promise.all([
    getCachedRecommendationCatalog(db, input.regionCode),
    getCachedAspectDefinitions(db),
    loadExchangeRates(db),
  ]);

  const found = findPhoneByName(catalog, input.phone);
  if (!('phone' in found)) {
    return found.candidates.length > 0
      ? `Which one do you mean: ${found.candidates.join(', ')}?`
      : 'We could not find that phone in the catalog for your region.';
  }

  const pickIds = new Set(turn.pickIds);
  const result = explainWhyNot({
    phone: found.phone,
    picks: catalog.filter((c) => pickIds.has(c.phoneId)),
    requirements,
    defaultWeights: buildDefaultAspectWeights(definitions),
    exchangeRates,
  });
  return formatWhyNot(`${found.phone.brand} ${found.phone.model}`, result);
}
