#!/usr/bin/env tsx
/**
 * Correct stored phones to their verified facts and archive the entries that are not phones.
 *
 * Purpose: the sourced values in `verified-specs.json` win over anything a catalog run wrote earlier.
 *
 * Notes: prints what would change and writes nothing unless `--apply` is passed. Safe to run repeatedly. Archiving
 * keeps the rows and their evidence.
 *
 * Usage:
 *   pnpm catalog:apply-verified            # report only
 *   pnpm catalog:apply-verified --apply
 *
 * Used by: `.github/workflows/catalog-refresh.yml`.
 */
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import { planVerifiedCorrection } from '../src/services/catalog/apply-verified';
import { generateAliasCandidates } from '../src/services/catalog/aliases';
import { ARCHIVED_SLUGS, verifiedEntry } from '../src/services/catalog/verified-specs';
import { closeDb, getDb } from '../src/services/db/client';
import {
  catalogCandidates,
  crawlQueue,
  phoneAliases,
  phoneRegionalDetails,
  phones,
  sources,
} from '../src/services/db/schema';
import { FALLBACK_RATES } from '../src/lib/regions';
import { revalidatePublicTags } from './lib/revalidate-client';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const db = getDb();
  try {
    const rows = await db
      .select({
        id: phones.id,
        slug: phones.slug,
        brand: phones.brand,
        model: phones.model,
        status: phones.status,
        launchDate: phones.launchDate,
        msrpUsd: phones.msrpUsd,
        specJson: phones.specJson,
      })
      .from(phones);

    const toArchive = rows.filter((r) => r.slug in ARCHIVED_SLUGS && r.status !== 'archived');
    const corrections = rows.flatMap((row) => {
      if (row.status === 'archived') return [];
      const plan = planVerifiedCorrection(row);
      return plan ? [{ row, plan }] : [];
    });

    for (const { row, plan } of corrections) console.log(`${row.slug}: ${plan.changed.join(', ')}`);
    for (const row of toArchive) console.log(`${row.slug}: archive (${ARCHIVED_SLUGS[row.slug]})`);
    console.log(
      `[catalog:apply-verified] ${corrections.length} to correct, ${toArchive.length} to archive, of ${rows.length} phones.`,
    );
    if (!apply) {
      console.log('Nothing written. Pass --apply to write.');
      return;
    }

    await db.transaction(async (tx) => {
      for (const { row, plan } of corrections) {
        await tx
          .update(phones)
          .set({ ...plan.set, updatedAt: new Date() })
          .where(eq(phones.id, row.id));

        const msrp = verifiedEntry(row.slug)?.msrpUsd;
        if (msrp !== undefined && plan.changed.includes('msrpUsd')) {
          await tx
            .insert(phoneRegionalDetails)
            .values({
              phoneId: row.id,
              countryCode: 'US',
              price: msrp.toFixed(2),
              currency: 'USD',
              priceSource: 'verified_msrp',
              isEstimated: false,
            })
            .onConflictDoUpdate({
              target: [phoneRegionalDetails.phoneId, phoneRegionalDetails.countryCode],
              set: {
                price: msrp.toFixed(2),
                priceSource: 'verified_msrp',
                isEstimated: false,
                updatedAt: new Date(),
              },
            });
          const rate = FALLBACK_RATES['IN'] ?? 83.5;
          await tx
            .insert(phoneRegionalDetails)
            .values({
              phoneId: row.id,
              countryCode: 'IN',
              price: String(Math.round(msrp * rate)),
              currency: 'INR',
              priceSource: 'estimated',
              isEstimated: true,
              exchangeRateUsed: String(rate),
            })
            .onConflictDoUpdate({
              target: [phoneRegionalDetails.phoneId, phoneRegionalDetails.countryCode],
              set: {
                price: String(Math.round(msrp * rate)),
                exchangeRateUsed: String(rate),
                updatedAt: new Date(),
              },
              // A real India price is never replaced by a converted US one.
              setWhere: eq(phoneRegionalDetails.isEstimated, true),
            });
        }

        if (plan.set.brand || plan.set.model) {
          const { accepted } = generateAliasCandidates({
            brand: plan.set.brand ?? row.brand,
            model: plan.set.model ?? row.model,
            slug: row.slug,
          });
          for (const { alias, priority } of accepted) {
            await tx
              .insert(phoneAliases)
              .values({ phoneId: row.id, alias, priority })
              .onConflictDoNothing();
          }
        }
      }

      const ids = toArchive.map((r) => r.id);
      if (ids.length === 0) return;
      await tx
        .update(phones)
        .set({
          status: 'archived',
          nextIngestAt: null,
          nextScorecardAt: null,
          specJson: sql`${phones.specJson} || jsonb_build_object('_catalogArchive', jsonb_build_object('reason', 'not_a_phone_model', 'archivedAt', now()))`,
          updatedAt: new Date(),
        })
        .where(inArray(phones.id, ids));
      await tx
        .update(catalogCandidates)
        .set({
          status: 'skipped',
          decision: 'skip',
          issueCodes: ['archived_candidate'],
          retryAfter: null,
          updatedAt: new Date(),
        })
        .where(inArray(catalogCandidates.matchedPhoneId, ids));
      await tx
        .update(crawlQueue)
        .set({
          status: 'done',
          lastError: 'Archived device: processing disabled',
          updatedAt: new Date(),
        })
        .where(
          and(
            inArray(crawlQueue.phoneId, ids),
            inArray(crawlQueue.status, ['queued', 'in_progress', 'failed']),
          ),
        );
      await tx
        .update(sources)
        .set({ status: 'removed', updatedAt: new Date() })
        .where(and(inArray(sources.phoneId, ids), ne(sources.status, 'removed')));
    });

    const slugs = [...corrections.map((c) => c.row.slug), ...toArchive.map((r) => r.slug)];
    if (slugs.length > 0) {
      await revalidatePublicTags(
        ['phones', ...slugs.map((slug) => `phone:${slug}`)],
        'catalog:apply-verified',
      );
    }
    console.log('[catalog:apply-verified] Applied.');
  } finally {
    await closeDb();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
