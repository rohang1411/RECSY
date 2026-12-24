/**
 * Idempotent database seeder.
 *
 * Re-runs are safe: reference rows use `ON CONFLICT DO UPDATE` against a stable
 * natural key. Phones are insert-only: the starter specs are hand written, and
 * seeding must never replace what the catalog pipeline has since corrected. Embeddings are intentionally NOT computed here — they are
 * generated lazily by the ingestion pipeline (Phase 2+) for chunks and on
 * demand for `phones.spec_embedding` (run `pnpm spec-embed:backfill` after seed).
 */
import { sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { syncMissingFlagships } from '../../src/services/catalog/flagship-registry';
import { applyVerifiedSpec, verifiedEntry } from '../../src/services/catalog/verified-specs';
import { aspectDefinitions, phones } from '../../src/services/db/schema';
import { ASPECT_DEFINITION_SEEDS, validateAspectSeedWeights } from './aspect-definitions';
import { seedCatalogSourceProfiles } from './catalog-source-profiles';
import { seedCreatorProfiles } from './creator-profiles';
import { seedDomainProfiles } from './domain-profiles';
import { seedPhoneAliases } from './phone-aliases';
import { PHONE_SEEDS } from './phones-starter';
import { seedSubredditProfiles } from './subreddit-profiles';

export interface SeedSummary {
  aspects: { upserted: number };
  phones: { upserted: number };
  creatorProfiles: { upserted: number; disabledStale: number };
  subredditProfiles: { upserted: number };
  domainProfiles: { upserted: number };
  phoneAliases: { upserted: number };
  catalogSourceProfiles: { upserted: number };
}

/**
 * Seed both aspect definitions and the starter phone corpus.
 *
 * @param db Drizzle client connected with schema-modifying privileges
 *           (i.e. the `postgres` role on Supabase).
 */
export async function runSeeds(
  db: PostgresJsDatabase<Record<string, never>>,
): Promise<SeedSummary> {
  const aspects = await seedAspectDefinitions(db);
  const phonesUp = await seedPhones(db);
  await syncMissingFlagships(db);
  // Profile tables are independent; they can be run in any order.
  // `phoneAliases` MUST run after `phones` because it resolves FKs by slug.
  const creatorProfilesUp = await seedCreatorProfiles(db);
  const subredditProfilesUp = await seedSubredditProfiles(db);
  const domainProfilesUp = await seedDomainProfiles(db);
  const phoneAliasesUp = await seedPhoneAliases(db);
  const catalogSourceProfilesUp = await seedCatalogSourceProfiles(db);
  return {
    aspects,
    phones: phonesUp,
    creatorProfiles: creatorProfilesUp,
    subredditProfiles: subredditProfilesUp,
    domainProfiles: domainProfilesUp,
    phoneAliases: phoneAliasesUp,
    catalogSourceProfiles: catalogSourceProfilesUp,
  };
}

async function seedAspectDefinitions(
  db: PostgresJsDatabase<Record<string, never>>,
): Promise<SeedSummary['aspects']> {
  validateAspectSeedWeights(ASPECT_DEFINITION_SEEDS);

  const rows = ASPECT_DEFINITION_SEEDS.map((seed) => ({
    aspect: seed.aspect,
    version: seed.version,
    description: seed.description,
    queryPrompts: [...seed.queryPrompts],
    defaultWeight: seed.defaultWeight,
  }));

  const result = await db
    .insert(aspectDefinitions)
    .values(rows)
    .onConflictDoUpdate({
      target: [aspectDefinitions.aspect, aspectDefinitions.version],
      set: {
        description: sql`excluded.description`,
        queryPrompts: sql`excluded.query_prompts`,
        defaultWeight: sql`excluded.default_weight`,
      },
    })
    .returning({ id: aspectDefinitions.id });

  return { upserted: result.length };
}

async function seedPhones(
  db: PostgresJsDatabase<Record<string, never>>,
): Promise<SeedSummary['phones']> {
  const rows = PHONE_SEEDS.map((seed) => {
    const facts = verifiedEntry(seed.slug);
    return {
      slug: seed.slug,
      brand: facts?.brand ?? seed.brand,
      model: facts?.model ?? seed.model,
      variant: seed.variant ?? null,
      tagline: seed.tagline,
      launchDate: new Date(facts?.launchDate ?? seed.launchDate),
      msrpUsd: facts?.msrpUsd?.toFixed(2) ?? seed.msrpUsd,
      imageUrl: seed.imageUrl ?? null,
      mediaStatus: (seed.imageUrl?.startsWith('/phones/')
        ? 'local_ok'
        : seed.imageUrl
          ? 'remote_only'
          : 'missing') as 'local_ok' | 'remote_only' | 'missing',
      status: seed.status,
      specJson: applyVerifiedSpec(seed.slug, seed.specJson as unknown as Record<string, unknown>),
      regionAvailability: [...seed.regionAvailability],
    };
  });

  const result = await db
    .insert(phones)
    .values(rows)
    .onConflictDoNothing({ target: phones.slug })
    .returning({ id: phones.id });

  return { upserted: result.length };
}
