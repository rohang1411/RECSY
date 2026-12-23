/**
 * Promote and skip actions for the catalog review page.
 *
 * Contents: `promoteAction`, `skipAction`.
 *
 * Notes: server actions can be called without the page, so each checks the operator itself.
 *
 * Used by: `./page.tsx`.
 */
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { promoteCatalogCandidate } from '@/services/catalog/promote';
import { skipCandidate } from '@/services/catalog/review';
import { getDb } from '@/services/db/client';
import { requireInternalAccess } from '@/services/internal/auth';
import { logger } from '@/services/logger';

const log = logger.child({ component: 'catalog-review' });

async function candidateId(form: FormData): Promise<string> {
  await requireInternalAccess();
  return z.string().uuid().parse(form.get('id'));
}

export async function promoteAction(form: FormData): Promise<void> {
  const id = await candidateId(form);
  // A blocked promotion records its issues, which the page then shows.
  const result = await promoteCatalogCandidate(getDb(), id);
  log.info({ candidateId: id, action: result.action }, 'operator promoted a candidate');
  revalidatePath('/internal/catalog');
}

export async function skipAction(form: FormData): Promise<void> {
  const id = await candidateId(form);
  await skipCandidate(getDb(), id);
  log.info({ candidateId: id }, 'operator skipped a candidate');
  revalidatePath('/internal/catalog');
}
