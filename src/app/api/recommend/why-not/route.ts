/**
 * POST /api/recommend/why-not: explain why a named phone is not among a turn's picks (Plan 35 WP-43).
 *
 * Contents: one handler.
 *
 * Notes: see `../turn-route.ts` for ownership and limits.
 *
 * Used by: `WhyNot` in `src/components/recommend/`.
 */
import { z } from 'zod';

import { whyNotForTurn } from '@/services/recommender/turn-tools';

import { turnRefShape, turnRoute } from '../turn-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = turnRoute(
  'POST /api/recommend/why-not',
  z.object({ ...turnRefShape, phone: z.string().trim().min(2).max(80) }),
  async (db, owner, input) => {
    const answer = await whyNotForTurn(db, owner, input);
    return answer === null ? null : { answer };
  },
);
