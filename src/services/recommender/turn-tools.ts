/**
 * Follow-up questions about one stored recommendation turn, answered by the ranker (Plan 35 WP-43).
 *
 * Contents: `whyNotForTurn` ("why not X?") and `rerankTurn` (the picks with constraints removed).
 *
 * Notes: the turn must belong to the caller. No LLM call, no quota charge and nothing is stored. Both re-rank
 * against the current catalog of the caller's region.
 *
 * Used by: `src/app/api/recommend/why-not/route.ts`, `src/app/api/recommend/rerank/route.ts`.
 */
import { sql } from 'drizzle-orm';

import { loadExchangeRates } from '@/services/catalog/exchange-rates';
import type { AppQueryDb } from '@/services/db/client';

import { getCachedAspectDefinitions } from './aspect-definitions-cache';
import { getCachedRecommendationCatalog } from './catalog-cache';
import { dropConstraints, listConstraints } from './constraints';
import { rankCandidates } from './match';
import type { UserRequirements } from './requirements-schema';
import { buildDefaultAspectWeights } from './run-recommendation';
import { buildOwnerPredicate, type SessionOwner } from './sessions/owner';
import { explainWhyNot, findPhoneByName, formatWhyNot } from './why-not';

export interface TurnRef {
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly regionCode: string;
}

/** `null` when the turn does not exist, is not the caller's, or has no picks to compare against. */
async function loadTurn(db: AppQueryDb, owner: SessionOwner, ref: TurnRef) {
  const rows = (await db.execute(sql`
    SELECT t.extracted_requirements AS requirements, t.candidate_phone_ids AS "pickIds"
      FROM recommendation_turns t
      JOIN recommendation_sessions s ON s.id = t.session_id
     WHERE s.id = ${ref.sessionId}::uuid
       AND t.turn_index = ${ref.turnIndex}
       AND s.status IN ('active', 'archived')
       AND ${buildOwnerPredicate(owner, 's')}
  `)) as unknown as { requirements: UserRequirements | null; pickIds: string[] }[];
  const turn = rows[0];
  const requirements = turn?.requirements;
  if (!turn || !requirements?.brand_preference || turn.pickIds.length === 0) return null;

  const [catalog, definitions, exchangeRates] = await Promise.all([
    getCachedRecommendationCatalog(db, ref.regionCode),
    getCachedAspectDefinitions(db),
    loadExchangeRates(db),
  ]);
  return {
    requirements,
    pickIds: new Set(turn.pickIds),
    catalog,
    defaultWeights: buildDefaultAspectWeights(definitions),
    exchangeRates,
  };
}

export async function whyNotForTurn(
  db: AppQueryDb,
  owner: SessionOwner,
  input: TurnRef & { readonly phone: string },
): Promise<string | null> {
  const turn = await loadTurn(db, owner, input);
  if (!turn) return null;

  const found = findPhoneByName(turn.catalog, input.phone);
  if (!('phone' in found)) {
    return found.candidates.length > 0
      ? `Which one do you mean: ${found.candidates.join(', ')}?`
      : 'We could not find that phone in the catalog for your region.';
  }

  const result = explainWhyNot({
    ...turn,
    phone: found.phone,
    picks: turn.catalog.filter((c) => turn.pickIds.has(c.phoneId)),
  });
  return formatWhyNot(`${found.phone.brand} ${found.phone.model}`, result);
}

export interface Rerank {
  readonly constraints: readonly { id: string; chip: string }[];
  /** Null until at least one constraint is removed. */
  readonly picks: readonly { slug: string; name: string }[] | null;
}

export async function rerankTurn(
  db: AppQueryDb,
  owner: SessionOwner,
  input: TurnRef & { readonly drop: readonly string[] },
): Promise<Rerank | null> {
  const turn = await loadTurn(db, owner, input);
  if (!turn) return null;

  const constraints = listConstraints(turn.requirements).map(({ id, chip }) => ({ id, chip }));
  if (input.drop.length === 0) return { constraints, picks: null };

  const ranked = rankCandidates(
    turn.catalog,
    dropConstraints(turn.requirements, input.drop),
    turn.defaultWeights,
    { exchangeRates: turn.exchangeRates },
  );
  return {
    constraints,
    picks: ranked.picks.map((p) => ({ slug: p.slug, name: `${p.brand} ${p.model}` })),
  };
}
