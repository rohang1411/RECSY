/**
 * POST /api/recommend/rerank: a turn's constraints, and the picks with some of them removed (Plan 35 WP-43).
 *
 * Contents: one handler.
 *
 * Notes: see `../turn-route.ts` for ownership and limits. The result is a preview; the turn is not changed.
 *
 * Used by: `ConstraintChips` in `src/components/recommend/`.
 */
import { z } from 'zod';

import { rerankTurn } from '@/services/recommender/turn-tools';

import { turnRefShape, turnRoute } from '../turn-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = turnRoute(
  'POST /api/recommend/rerank',
  z.object({ ...turnRefShape, drop: z.array(z.string().max(200)).max(30).default([]) }),
  rerankTurn,
);
