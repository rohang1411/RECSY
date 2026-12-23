/**
 * Drizzle schema — single source of truth for the Postgres schema.
 *
 * Conventions (enforced by reviewers, not tooling):
 *   - Every table uses a `uuid` PK with `gen_random_uuid()`.
 *   - Every table has `createdAt` (and `updatedAt` where mutation matters).
 *   - Timestamps are `timestamptz`, defaulting to `now()`.
 *   - Enums are declared once here and reused everywhere; never use raw `text`
 *     for finite sets.
 *   - Foreign-key cascades default to `restrict`; only enable `cascade` when
 *     child rows are strictly owned by the parent.
 *
 * Migrations are generated via `pnpm db:generate` (drizzle-kit).
 * Do NOT hand-edit generated SQL unless adding RLS policies or extensions.
 */
import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const phoneStatusEnum = pgEnum('phone_status', [
  'active',
  'discontinued',
  'upcoming',
  'archived',
]);

export const sourceTypeEnum = pgEnum('source_type', ['youtube', 'reddit', 'article', 'gsmarena']);
export const sourceStatusEnum = pgEnum('source_status', ['active', 'removed', 'stale']);

export const aspectEnum = pgEnum('aspect', [
  'camera',
  'battery',
  'performance',
  'display',
  'build',
  'software',
  'value',
]);

export const recommendationIntentEnum = pgEnum('recommendation_intent', [
  'recommend',
  'chat',
  'browse',
  'clarify',
]);

export const sessionStatusEnum = pgEnum('session_status', [
  'active',
  'closed',
  'archived',
  'deleted',
]);

export const feedbackEventEnum = pgEnum('feedback_event', [
  'click',
  'dismiss',
  'refine',
  'thumbs_up',
  'thumbs_down',
]);

export const ingestStatusEnum = pgEnum('ingest_status', [
  'started',
  'success',
  'failed',
  'skipped',
]);

export const ingestTierEnum = pgEnum('ingest_tier', ['hot', 'warm', 'cold']);

export const publishedPrecisionEnum = pgEnum('published_precision', ['day', 'month', 'year']);

export const sourcePhoneRoleEnum = pgEnum('source_phone_role', ['primary', 'secondary']);

export const profileStatusEnum = pgEnum('profile_status', ['active', 'disabled']);

export const crawlQueueStatusEnum = pgEnum('crawl_queue_status', [
  'queued',
  'in_progress',
  'done',
  'failed',
]);

export const sentimentSummaryEnum = pgEnum('sentiment_summary', [
  'positive',
  'mixed',
  'negative',
  'neutral',
]);

export const temporalCategoryEnum = pgEnum('temporal_category', [
  'launch',
  'long_term_6m',
  'long_term_1y',
  'comparison',
  'reliability',
  'general',
]);
export type TemporalCategory = (typeof temporalCategoryEnum.enumValues)[number];

export const catalogPhoneMediaStatusEnum = pgEnum('catalog_phone_media_status', [
  'local_ok',
  'remote_only',
  'missing',
  'blocked',
]);

export const catalogRunKindEnum = pgEnum('catalog_run_kind', [
  'scheduled',
  'manual',
  'dry_run',
  'resume',
]);

export const catalogRunStatusEnum = pgEnum('catalog_run_status', [
  'running',
  'success',
  'partial',
  'failed',
  'cancelled',
]);

export const catalogSourceProfileTypeEnum = pgEnum('catalog_source_profile_type', [
  'wikidata',
  'media',
  'oem_sitemap',
  'licensed_api',
  'aggregator',
  'search',
]);

export const catalogSnapshotStatusEnum = pgEnum('catalog_snapshot_status', [
  'active',
  'pruned',
  'failed',
]);

export const catalogCandidateDecisionEnum = pgEnum('catalog_candidate_decision', [
  'pending_review',
  'promote',
  'update_existing',
  'matched_existing',
  'configuration',
  'skip',
  'quarantine',
]);

export const catalogCandidateStatusEnum = pgEnum('catalog_candidate_status', [
  'discovered',
  'fetched',
  'extracted',
  'validated',
  'ready_to_promote',
  'promoted',
  'skipped',
  'quarantined',
  'failed',
  'failed_transient',
  'rate_limited',
  'quota_exhausted',
]);

export const phoneIdentityTypeEnum = pgEnum('phone_identity_type', [
  'legacy_slug',
  'canonical_key',
  'official_url',
  'wikidata_qid',
  'provider_id',
  'oem_product_id',
  'model_number',
  'sku',
  'gtin',
]);

export const phoneMediaRightsStatusEnum = pgEnum('phone_media_rights_status', [
  'cache_allowed',
  'remote_only',
  'blocked',
  'unknown',
]);

export const phoneMediaAssetStatusEnum = pgEnum('phone_media_asset_status', [
  'active',
  'stale',
  'failed',
  'rejected',
]);

export const catalogIssueSeverityEnum = pgEnum('catalog_issue_severity', [
  'info',
  'warn',
  'blocker',
]);

// ---------------------------------------------------------------------------
// phones
// ---------------------------------------------------------------------------

export const phones = pgTable(
  'phones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    brand: text('brand').notNull(),
    model: text('model').notNull(),
    variant: text('variant'),
    tagline: text('tagline'),
    launchDate: timestamp('launch_date', { mode: 'date', withTimezone: true }),
    msrpUsd: numeric('msrp_usd', { precision: 10, scale: 2 }),
    imageUrl: text('image_url'),
    status: phoneStatusEnum('status').notNull().default('active'),
    // Normalized spec blob validated by Zod at the application layer.
    specJson: jsonb('spec_json').notNull().$type<Record<string, unknown>>().default({}),
    // Semantic embedding of the normalized spec description for the recommender.
    specEmbedding: vector('spec_embedding', { dimensions: 768 }),
    // e.g. ['US', 'IN', 'GB']. Used by future regional filtering.
    regionAvailability: text('region_availability')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /**
     * When the automated ingestion pipeline last ran for this phone. Null
     * means "never ingested". Surfaced in the phone-page empty-corpus UI.
     */
    lastIngestAt: timestamp('last_ingest_at', { withTimezone: true }),
    /**
     * When the scheduler should next pick this phone up. Set by the
     * ingestion pipeline on completion based on the freshness tier:
     *   hot  (launch ≤ 60d, or status='upcoming') → +3 days
     *   warm (60d < age ≤ 180d)                   → +7 days
     *   cold (age > 180d)                         → +14 days
     * Null => "eligible now".
     */
    nextIngestAt: timestamp('next_ingest_at', { withTimezone: true }),
    /** When scorecard was last computed for this phone. Null = never scored. */
    lastScorecardAt: timestamp('last_scorecard_at', { withTimezone: true }),
    /** When the scheduler should next re-score this phone. Null = eligible now. */
    nextScorecardAt: timestamp('next_scorecard_at', { withTimezone: true }),
    /** Internal catalog dedupe key. Nullable until legacy/catalog backfills derive it. */
    canonicalKey: text('canonical_key'),
    family: text('family'),
    generation: text('generation'),
    officialUrl: text('official_url'),
    announcedAt: timestamp('announced_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    discontinuedAt: timestamp('discontinued_at', { withTimezone: true }),
    catalogLastSeenAt: timestamp('catalog_last_seen_at', { withTimezone: true }),
    lastCatalogRefreshAt: timestamp('last_catalog_refresh_at', { withTimezone: true }),
    nextCatalogRefreshAt: timestamp('next_catalog_refresh_at', { withTimezone: true }),
    metadataConfidence: numeric('metadata_confidence', { precision: 3, scale: 2 }),
    specCompleteness: numeric('spec_completeness', { precision: 3, scale: 2 }),
    mediaStatus: catalogPhoneMediaStatusEnum('media_status'),
    /** Life-cycle milestones searched for this phone, e.g. ['launch', '6m', '1y']. */
    milestonesScouted: text('milestones_scouted')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * Outcome of the most recent ingest attempt:
     *   'success' | 'partial' | 'quota_exhausted' | 'failed' | null (never attempted).
     */
    lastIngestStatus: text('last_ingest_status'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('phones_brand_idx').on(t.brand),
    index('phones_status_idx').on(t.status),
    index('phones_spec_embedding_idx').using('hnsw', t.specEmbedding.op('vector_cosine_ops')),
    index('phones_next_ingest_at_idx').on(t.nextIngestAt),
    index('phones_next_scorecard_at_idx').on(t.nextScorecardAt),
    index('phones_last_ingest_status_idx').on(t.lastIngestStatus),
    uniqueIndex('phones_canonical_key_uniq').on(t.canonicalKey),
    index('phones_catalog_last_seen_idx').on(t.catalogLastSeenAt),
    index('phones_next_catalog_refresh_idx').on(t.nextCatalogRefreshAt),
  ],
);

// ---------------------------------------------------------------------------
// sources
// ---------------------------------------------------------------------------

export const sources = pgTable(
  'sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    type: sourceTypeEnum('type').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    author: text('author'),
    channel: text('channel'),
    language: text('language').notNull().default('en'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }).notNull().defaultNow(),
    contentHash: text('content_hash').notNull(),
    status: sourceStatusEnum('status').notNull().default('active'),
    rawJson: jsonb('raw_json').notNull().$type<Record<string, unknown>>().default({}),
    /** Curator output: 0..1 — how much of the content is about THIS phone. */
    relevance: numeric('relevance', { precision: 3, scale: 2 }),
    /** Curator output: 0..1 — review depth vs. blurb/rant. */
    quality: numeric('quality', { precision: 3, scale: 2 }),
    sentimentSummary: sentimentSummaryEnum('sentiment_summary'),
    /** Aspect enum values from aspect_definitions — stored as text[] for flexibility. */
    aspectsCovered: text('aspects_covered')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** YouTube view_count / Reddit score / article pageviews (when available). */
    viewCount: integer('view_count'),
    /** Normalized 0..1 engagement score — adapter-specific formula. */
    engagementScore: numeric('engagement_score', { precision: 4, scale: 3 }),
    /** Whether `publishedAt` is accurate to the day, month, or year only. */
    publishedPrecision: publishedPrecisionEnum('published_precision'),
    /** Temporal review category (launch, long_term_6m, long_term_1y, comparison, reliability, general). */
    temporalCategory: temporalCategoryEnum('temporal_category').notNull().default('general'),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    httpStatus: integer('http_status'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('sources_phone_url_uniq').on(t.phoneId, t.url),
    index('sources_phone_id_idx').on(t.phoneId),
    index('sources_status_idx').on(t.status),
    index('sources_verification_status_idx').on(t.verificationStatus),
    index('sources_temporal_category_idx').on(t.temporalCategory),
    index('sources_phone_temporal_idx').on(t.phoneId, t.temporalCategory),
    index('sources_url_content_hash_idx').on(t.url, t.contentHash),
  ],
);

// ---------------------------------------------------------------------------
// chunks
// ---------------------------------------------------------------------------

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    // Denormalized for fast phone-scoped retrieval without a join.
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    text: text('text').notNull(),
    // YouTube-only: second offset within the video.
    startTs: integer('start_ts'),
    endTs: integer('end_ts'),
    // Anchor string appended to the source URL to deep-link into the chunk
    // (e.g. `?t=125` for YouTube or a Reddit comment permalink fragment).
    anchor: text('anchor'),
    tokens: integer('tokens').notNull(),
    embedding: vector('embedding', { dimensions: 768 }).notNull(),
    embeddingModel: text('embedding_model').notNull().default('text-embedding-004'),
    /**
     * How the vector was made (Plan 35 WP-20): `ctx-template-v1` embeds the template preamble plus `raw_excerpt`;
     * `legacy-raw` embeds the excerpt alone and is re-embedded by `pnpm ingest:reembed`. `text` is always the
     * raw excerpt, so prompts, citations, FTS and the numeric check never see the preamble.
     */
    embeddingVersion: text('embedding_version').notNull().default('ctx-template-v1'),
    rawExcerpt: text('raw_excerpt'),
    contextualPreamble: text('contextual_preamble'),
    metadata: jsonb('metadata').notNull().$type<Record<string, unknown>>().default({}),
    /**
     * Content address (Plan 35 WP-05): sha256 of source, phone, scheme version, occurrence and raw
     * excerpt. Stable across re-ingest. NULL only for rows written by older code paths.
     */
    contentHash: text('content_hash'),
    /** `retired` chunks are no longer retrieved but still resolve for saved answers and labels. */
    status: text('status').$type<'active' | 'retired'>().notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('chunks_phone_id_idx').on(t.phoneId),
    index('chunks_source_id_idx').on(t.sourceId),
    uniqueIndex('chunks_source_content_hash_uq').on(t.sourceId, t.contentHash),
    index('chunks_phone_active_idx')
      .on(t.phoneId)
      .where(sql`${t.status} = 'active'`),
    index('chunks_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('chunks_embedding_version_idx')
      .on(t.embeddingVersion)
      .where(sql`${t.embeddingVersion} <> 'ctx-template-v1'`),
  ],
);

// ---------------------------------------------------------------------------
// aspect_definitions — aspects are data, not code.
// ---------------------------------------------------------------------------

export const aspectDefinitions = pgTable(
  'aspect_definitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    aspect: aspectEnum('aspect').notNull(),
    version: integer('version').notNull().default(1),
    description: text('description').notNull(),
    // Semantic query strings used by the scorecard agent to retrieve
    // aspect-relevant chunks (e.g. battery → ["battery life", "charging", ...]).
    queryPrompts: text('query_prompts')
      .array()
      .notNull()
      .default(sql`'{}'`),
    defaultWeight: numeric('default_weight', { precision: 4, scale: 3 }).notNull().default('0.15'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('aspect_definitions_aspect_version_uniq').on(t.aspect, t.version)],
);

// ---------------------------------------------------------------------------
// aspects — current calibrated score per phone × aspect.
// ---------------------------------------------------------------------------

export const aspects = pgTable(
  'aspects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    aspectDefinitionId: uuid('aspect_definition_id')
      .notNull()
      .references(() => aspectDefinitions.id, { onDelete: 'restrict' }),
    score: numeric('score', { precision: 3, scale: 1 }).notNull(),
    rawScore: numeric('raw_score', { precision: 3, scale: 1 }).notNull(),
    confidence: numeric('confidence', { precision: 3, scale: 2 }).notNull(),
    nSources: integer('n_sources').notNull().default(0),
    nSupporting: integer('n_supporting').notNull().default(0),
    nDissenting: integer('n_dissenting').notNull().default(0),
    summary: text('summary').notNull().default(''),
    /** Array of `{ chunkId, excerpt, sentiment, anchor }`. */
    supportingQuotes: jsonb('supporting_quotes').notNull().$type<unknown[]>().default([]),
    dissentingQuotes: jsonb('dissenting_quotes').notNull().$type<unknown[]>().default([]),
    /** Model that produced this score; null for rows written before Plan 35 WP-25. */
    scorerModel: text('scorer_model'),
    /** Hash of the extraction prompt template that produced it (see `scorecardPromptHash`). */
    promptHash: text('prompt_hash'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('aspects_phone_aspect_uniq').on(t.phoneId, t.aspectDefinitionId),
    index('aspects_phone_id_idx').on(t.phoneId),
  ],
);

// ---------------------------------------------------------------------------
// scorecard_runs — Telemetry and caching guard for aspect extraction
// ---------------------------------------------------------------------------

export const scorecardRuns = pgTable(
  'scorecard_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id').references(() => phones.id, { onDelete: 'set null' }),
    aspect: aspectEnum('aspect').notNull(),
    status: ingestStatusEnum('status').notNull(),
    skipReason: text('skip_reason'),
    chunkFingerprint: text('chunk_fingerprint'),
    scorerModel: text('scorer_model'),
    promptHash: text('prompt_hash'),
    score: numeric('score', { precision: 3, scale: 1 }),
    confidence: numeric('confidence', { precision: 3, scale: 2 }),
    nSources: integer('n_sources'),
    durationMs: integer('duration_ms'),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('scorecard_runs_phone_idx').on(t.phoneId),
    index('scorecard_runs_status_idx').on(t.status),
    index('scorecard_runs_started_at_idx').on(t.startedAt),
  ],
);

// ---------------------------------------------------------------------------
// Recommender clients, sessions, turns, feedback, shares.
// ---------------------------------------------------------------------------

/**
 * Anonymous or authenticated client device record.
 * Opaque ownership token; the current single-session API uses its random session cookie.
 */
export const recommendationClients = pgTable(
  'recommendation_clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientToken: text('client_token').notNull().unique(),
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
    userId: uuid('user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('recommendation_clients_user_idx')
      .on(t.userId)
      .where(sql`${t.userId} is not null`),
  ],
);

/**
 * Individual recommendation conversation thread.
 * A client owns multiple isolated recommendation sessions.
 */
export const recommendationSessions = pgTable(
  'recommendation_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => recommendationClients.id, { onDelete: 'cascade' }),
    userId: uuid('user_id'),
    deviceId: text('device_id'),
    title: text('title').notNull().default('New Recommendation'),
    titleSource: text('title_source').notNull().default('default'),
    firstMessage: text('first_message'),
    primaryIntent: text('primary_intent'),
    isPinned: boolean('is_pinned').notNull().default(false),
    status: sessionStatusEnum('status').notNull().default('active'),
    turnCount: integer('turn_count').notNull().default(0),
    nextTurnIndex: integer('next_turn_index').notNull().default(0),
    lastTurnAt: timestamp('last_turn_at', { withTimezone: true }).notNull().defaultNow(),
    lastPicksSummary:
      jsonb('last_picks_summary').$type<Array<{ brand: string; model: string; slug: string }>>(),
    metadata: jsonb('metadata')
      .$type<{
        regionCode?: string;
        currency?: string;
        topAspects?: string[];
        lastTurnIndex?: number;
      }>()
      .default({}),
    sessionCookie: text('session_cookie').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'recommendation_sessions_title_source_chk',
      sql`${t.titleSource} in ('default','heuristic','llm','user')`,
    ),
    index('idx_recommendation_sessions_client_status_updated').on(
      t.clientId,
      t.status,
      t.updatedAt,
    ),
    index('idx_recommendation_sessions_updated_at').on(t.updatedAt),
    index('rs_user_recent_idx')
      .on(t.userId, t.lastTurnAt.desc(), t.id.desc())
      .where(sql`${t.userId} is not null and ${t.status} in ('active','archived')`),
    index('rs_device_recent_idx')
      .on(t.deviceId, t.lastTurnAt.desc(), t.id.desc())
      .where(
        sql`${t.userId} is null and ${t.deviceId} is not null and ${t.status} in ('active','archived')`,
      ),
    index('rs_deleted_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.status} = 'deleted'`),
  ],
);

export const recommendationTurns = pgTable(
  'recommendation_turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => recommendationSessions.id, { onDelete: 'cascade' }),
    turnIndex: integer('turn_index').notNull(),
    userMessage: text('user_message').notNull(),
    intent: recommendationIntentEnum('intent').notNull(),
    extractedRequirements: jsonb('extracted_requirements').$type<Record<string, unknown>>(),
    candidatePhoneIds: uuid('candidate_phone_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    picks: jsonb('picks').$type<unknown[]>(),
    clarifyingQuestion: text('clarifying_question'),
    resultMeta: jsonb('result_meta').$type<{
      v: 1;
      relaxed?: string[];
      refined?: boolean;
      scoresTied?: boolean;
      scorecardMissing?: boolean;
      topAspects?: string[];
      regionCode?: string;
      currency?: string;
    }>(),
    latencyMs: integer('latency_ms'),
    leaseId: uuid('lease_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('recommendation_turns_session_turn_uniq').on(t.sessionId, t.turnIndex),
    index('idx_recommendation_turns_session_idx').on(t.sessionId, t.turnIndex),
    index('recommendation_turns_lease_idx')
      .on(t.leaseId)
      .where(sql`${t.leaseId} is not null`),
  ],
);

/**
 * Read-only shareable recommendation snapshots.
 */
export const recommendationShares = pgTable('recommendation_shares', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => recommendationSessions.id, { onDelete: 'cascade' }),
  shareToken: text('share_token').notNull().unique(),
  frozenState: jsonb('frozen_state').notNull(),
  viewsCount: integer('views_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
});

export const recommendationFeedback = pgTable(
  'recommendation_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: uuid('turn_id')
      .notNull()
      .references(() => recommendationTurns.id, { onDelete: 'cascade' }),
    phoneId: uuid('phone_id').references(() => phones.id, { onDelete: 'set null' }),
    event: feedbackEventEnum('event').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('recommendation_feedback_turn_id_idx').on(t.turnId)],
);

// ---------------------------------------------------------------------------
// Chat queries (analytics).
// ---------------------------------------------------------------------------

export const chatQueries = pgTable(
  'chat_queries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    sessionCookie: text('session_cookie'),
    query: text('query').notNull(),
    answer: text('answer').notNull(),
    citations: jsonb('citations').notNull().$type<unknown[]>().default([]),
    retrievedChunkIds: uuid('retrieved_chunk_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    latencyMs: integer('latency_ms').notNull(),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    model: text('model').notNull(),
    userId: uuid('user_id'),
    leaseId: uuid('lease_id'),
    maxRetrievalSimilarity: doublePrecision('max_retrieval_similarity'),
    minRetrievalSimilarity: doublePrecision('min_retrieval_similarity'),
    retrievalMode: text('retrieval_mode').notNull().default('hybrid'),
    ftsHitCount: integer('fts_hit_count').notNull().default(0),
    isAbstention: boolean('is_abstention').notNull().default(false),
    abstentionReason: text('abstention_reason'),
    entailmentScore: doublePrecision('entailment_score'),
    unsupportedClaimCount: integer('unsupported_claim_count').notNull().default(0),
    citationCount: integer('citation_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('chat_queries_phone_id_idx').on(t.phoneId),
    index('chat_queries_user_idx')
      .on(t.userId)
      .where(sql`${t.userId} is not null`),
    index('chat_queries_lease_idx')
      .on(t.leaseId)
      .where(sql`${t.leaseId} is not null`),
    index('chat_queries_abstention_idx')
      .on(t.isAbstention)
      .where(sql`${t.isAbstention} = true`),
    index('chat_queries_created_at_idx').on(t.createdAt),
  ],
);

/** Feedback on one Q&A answer (Plan 35 WP-43). */
export const chatFeedback = pgTable(
  'chat_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    queryId: uuid('query_id')
      .notNull()
      .references(() => chatQueries.id, { onDelete: 'cascade' }),
    rating: text('rating').notNull(),
    reason: text('reason'),
    sentence: text('sentence'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('chat_feedback_query_uniq').on(t.queryId)],
);

/** Cases picked for human review (Plan 35 WP-16). References only; rows go when the source row goes. */
export const evalReviewQueue = pgTable(
  'eval_review_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    queryId: uuid('query_id').references(() => chatQueries.id, { onDelete: 'cascade' }),
    turnId: uuid('turn_id').references(() => recommendationTurns.id, { onDelete: 'cascade' }),
    stratum: text('stratum').notNull(),
    verdict: text('verdict'),
    tag: text('tag'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('eval_review_queue_query_uniq').on(t.queryId),
    uniqueIndex('eval_review_queue_turn_uniq').on(t.turnId),
  ],
);

// ---------------------------------------------------------------------------
// LLM response cache — critical for zero-budget operation.
// ---------------------------------------------------------------------------

export const llmCache = pgTable(
  'llm_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    promptHash: text('prompt_hash').notNull().unique(),
    promptRaw: text('prompt_raw').notNull(),
    model: text('model').notNull(),
    response: jsonb('response').notNull(),
    hits: integer('hits').notNull().default(0),
    lastHitAt: timestamp('last_hit_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('llm_cache_model_idx').on(t.model)],
);

export const llmUsageEvents = pgTable(
  'llm_usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    operation: text('operation').notNull(),
    usageArea: text('usage_area').notNull().default('uncategorized'),
    usageFeature: text('usage_feature'),
    source: text('source'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    requestCount: integer('request_count').notNull().default(1),
    cached: boolean('cached').notNull().default(false),
    apiKeyIndex: integer('api_key_index'),
    latencyMs: integer('latency_ms'),
    errorCode: text('error_code'),
    metadata: jsonb('metadata').notNull().$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('llm_usage_events_created_at_idx').on(t.createdAt),
    index('llm_usage_events_area_idx').on(t.usageArea),
    index('llm_usage_events_model_idx').on(t.model),
  ],
);

// ---------------------------------------------------------------------------
// Ingestion telemetry.
// ---------------------------------------------------------------------------

export const ingestRuns = pgTable(
  'ingest_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    adapter: text('adapter').notNull(),
    phoneId: uuid('phone_id').references(() => phones.id, { onDelete: 'set null' }),
    sourceUrl: text('source_url'),
    status: ingestStatusEnum('status').notNull(),
    chunksCreated: integer('chunks_created').notNull().default(0),
    error: text('error'),
    /** Freshness tier at the time this run was dispatched. */
    tier: ingestTierEnum('tier'),
    /** e.g. 'rss', 'search', 'sitemap', 'manual', 'gsmarena-lookup'. */
    discoveryStrategy: text('discovery_strategy'),
    /**
     * If status='skipped' because of a filter (curator/disambiguator/etc),
     * the machine-readable reason for auditing false negatives.
     */
    rejectedReason: text('rejected_reason'),
    /** Pipeline stage that produced this record (discover, fetch, curator, embed, write, …). */
    stage: text('stage'),
    /** Machine-readable error category for retry routing. */
    errorCode: text('error_code'),
    /** Earliest UTC time this source is eligible for retry. Null = eligible now. */
    retryAfter: timestamp('retry_after', { withTimezone: true }),
    /** Candidate title at failure time — used when resuming without re-discovery. */
    candidateTitle: text('candidate_title'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
  },
  (t) => [
    index('ingest_runs_adapter_idx').on(t.adapter),
    index('ingest_runs_status_idx').on(t.status),
    index('ingest_runs_rejected_reason_idx').on(t.rejectedReason),
    index('ingest_runs_started_at_idx').on(t.startedAt),
    index('ingest_runs_phone_status_stage_idx').on(t.phoneId, t.status, t.stage),
    index('ingest_runs_error_code_started_idx').on(t.errorCode, t.startedAt),
  ],
);

// ---------------------------------------------------------------------------
// Automated ingestion pipeline — profiles, queues, and politeness state.
// ---------------------------------------------------------------------------

/**
 * Fuzzy-match helpers. A title like "S25 Ultra long-term" resolves to the
 * Samsung Galaxy S25 Ultra via a row here; the alias may be abbreviated,
 * colloquial, or region-specific.
 */
export const phoneAliases = pgTable(
  'phone_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    alias: text('alias').notNull(),
    /** Higher priority wins in tie-breakers across multiple phones. */
    priority: integer('priority').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('phone_aliases_phone_alias_uniq').on(t.phoneId, t.alias),
    index('phone_aliases_alias_idx').on(t.alias),
  ],
);

/**
 * Known tech YouTube / Reddit / editorial creators we actively monitor.
 * `platform` is an open string (not an enum) so we can add platforms without
 * a migration; values in use today: 'youtube', 'reddit', 'article'.
 */
export const creatorProfiles = pgTable(
  'creator_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    platform: text('platform').notNull(),
    /** YouTube channel_id, Reddit username, or article site slug. */
    externalId: text('external_id').notNull(),
    handle: text('handle').notNull(),
    trustWeight: numeric('trust_weight', { precision: 3, scale: 2 }).notNull().default('0.8'),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    status: profileStatusEnum('status').notNull().default('active'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('creator_profiles_platform_external_uniq').on(t.platform, t.externalId),
    index('creator_profiles_status_idx').on(t.status),
  ],
);

/** Subreddits we search/poll — a superset of the legacy hardcoded allowlist. */
export const subredditProfiles = pgTable(
  'subreddit_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().unique(),
    /** 'general' (cross-brand) vs 'device' (tied to one phone family). */
    scope: text('scope').notNull().default('general'),
    minScore: integer('min_score').notNull().default(20),
    trustWeight: numeric('trust_weight', { precision: 3, scale: 2 }).notNull().default('0.7'),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    status: profileStatusEnum('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('subreddit_profiles_status_idx').on(t.status)],
);

/**
 * Per-host crawl configuration. The `http.ts` wrapper reads these at request
 * time to decide rate limits, UA choice, and whether to consult robots.txt.
 */
export const domainProfiles = pgTable(
  'domain_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. 'gsmarena.com' — stored lowercase, without www. */
    host: text('host').notNull().unique(),
    trustWeight: numeric('trust_weight', { precision: 3, scale: 2 }).notNull().default('0.5'),
    rateLimitMs: integer('rate_limit_ms').notNull().default(3_000),
    robotsRespected: boolean('robots_respected').notNull().default(true),
    /** Last-parsed robots.txt, kept as parsed ruleset for O(1) matching. */
    robotsJson: jsonb('robots_json').$type<unknown>(),
    robotsFetchedAt: timestamp('robots_fetched_at', { withTimezone: true }),
    /** Optional direct RSS feed endpoint for scout discovery. */
    rssFeedUrl: text('rss_feed_url'),
    status: profileStatusEnum('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('domain_profiles_status_idx').on(t.status)],
);

/**
 * Many-to-many: one YouTube comparison video can reference several phones.
 * `chunks.phoneId` stays denormalised to the PRIMARY phone for fast
 * retrieval; `source_phone_links` surfaces the source on secondary phone
 * pages via a second query.
 */
export const sourcePhoneLinks = pgTable(
  'source_phone_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    role: sourcePhoneRoleEnum('role').notNull(),
    /** Optional per-phone relevance from the disambiguator. */
    relevance: numeric('relevance', { precision: 3, scale: 2 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('source_phone_links_source_phone_uniq').on(t.sourceId, t.phoneId),
    index('source_phone_links_phone_idx').on(t.phoneId),
  ],
);

/**
 * Work queue for the scheduler. The tiered daily cron picks rows where
 * status='queued' AND scheduledFor <= now(). Retries bump `attempts` and
 * re-queue with exponential backoff (handled in TS, not SQL).
 */
export const crawlQueue = pgTable(
  'crawl_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    adapter: text('adapter').notNull(),
    tier: ingestTierEnum('tier').notNull().default('warm'),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    status: crawlQueueStatusEnum('status').notNull().default('queued'),
    /** Optional direct URL (creator-watch populates this; scheduler discovery leaves null). */
    url: text('url'),
    /** Temporal category for the review (launch, long_term_6m, long_term_1y, comparison, reliability, general). */
    temporalCategory: temporalCategoryEnum('temporal_category').notNull().default('general'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('crawl_queue_status_sched_idx').on(t.status, t.scheduledFor),
    index('crawl_queue_phone_idx').on(t.phoneId),
    index('crawl_queue_temporal_category_idx').on(t.temporalCategory),
  ],
);

/**
 * Per-host token-bucket state, persisted so that parallel GitHub Actions
 * shards cooperate via UPSERT. Updated on every request by `http.ts`.
 */
export const rateLimitState = pgTable('rate_limit_state', {
  host: text('host').primaryKey(),
  /** When the CURRENT window started. */
  windowStart: timestamp('window_start', { withTimezone: true }).notNull().defaultNow(),
  reqCount: integer('req_count').notNull().default(0),
  /** Earliest time a new request is allowed. */
  nextAllowedAt: timestamp('next_allowed_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Automated phone catalog refresh pipeline.
// ---------------------------------------------------------------------------

export const catalogRuns = pgTable(
  'catalog_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: catalogRunKindEnum('kind').notNull().default('manual'),
    status: catalogRunStatusEnum('status').notNull().default('running'),
    stage: text('stage'),
    checkpointJson: jsonb('checkpoint_json').notNull().$type<Record<string, unknown>>().default({}),
    createdCount: integer('created_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    quarantinedCount: integer('quarantined_count').notNull().default(0),
    error: text('error'),
    errorCode: text('error_code'),
    requestCount: integer('request_count').notNull().default(0),
    llmCallCount: integer('llm_call_count').notNull().default(0),
    maxWallMs: integer('max_wall_ms'),
    maxRequests: integer('max_requests'),
    maxNewPromotions: integer('max_new_promotions'),
    maxLlmCalls: integer('max_llm_calls'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
  },
  (t) => [
    index('catalog_runs_status_idx').on(t.status),
    index('catalog_runs_started_at_idx').on(t.startedAt),
  ],
);

export const catalogSourceProfiles = pgTable(
  'catalog_source_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceKey: text('source_key').notNull().unique(),
    type: catalogSourceProfileTypeEnum('type').notNull(),
    priority: integer('priority').notNull().default(50),
    trustWeight: numeric('trust_weight', { precision: 3, scale: 2 }).notNull().default('0.50'),
    enabled: boolean('enabled').notNull().default(true),
    baseUrls: text('base_urls')
      .array()
      .notNull()
      .default(sql`'{}'`),
    sitemapUrls: text('sitemap_urls')
      .array()
      .notNull()
      .default(sql`'{}'`),
    allowedUrlPatterns: text('allowed_url_patterns')
      .array()
      .notNull()
      .default(sql`'{}'`),
    robotsRespected: boolean('robots_respected').notNull().default(true),
    rateLimitMs: integer('rate_limit_ms').notNull().default(3_000),
    monthlyRequestBudget: integer('monthly_request_budget'),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    lastSuccessfulAt: timestamp('last_successful_at', { withTimezone: true }),
    cursorJson: jsonb('cursor_json').notNull().$type<Record<string, unknown>>().default({}),
    configJson: jsonb('config_json').notNull().$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('catalog_source_profiles_enabled_idx').on(t.enabled),
    index('catalog_source_profiles_type_idx').on(t.type),
  ],
);

export const catalogSnapshots = pgTable(
  'catalog_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceKey: text('source_key').notNull(),
    url: text('url').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    contentHash: text('content_hash').notNull(),
    etag: text('etag'),
    lastModified: text('last_modified'),
    headersJson: jsonb('headers_json').notNull().$type<Record<string, unknown>>().default({}),
    bodyRef: text('body_ref'),
    bodyBytes: integer('body_bytes'),
    contentType: text('content_type'),
    status: catalogSnapshotStatusEnum('status').notNull().default('active'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('catalog_snapshots_source_hash_uniq').on(t.sourceKey, t.contentHash),
    index('catalog_snapshots_url_idx').on(t.canonicalUrl),
    index('catalog_snapshots_fetched_idx').on(t.fetchedAt),
  ],
);

export const catalogCandidates = pgTable(
  'catalog_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    firstRunId: uuid('first_run_id').references(() => catalogRuns.id, { onDelete: 'set null' }),
    lastRunId: uuid('last_run_id').references(() => catalogRuns.id, { onDelete: 'set null' }),
    stableKey: text('stable_key').notNull(),
    sourceKey: text('source_key').notNull(),
    sourceType: text('source_type').notNull(),
    externalId: text('external_id'),
    sourceUrl: text('source_url'),
    candidateTitle: text('candidate_title').notNull(),
    rawCandidateJson: jsonb('raw_candidate_json')
      .notNull()
      .$type<Record<string, unknown>>()
      .default({}),
    normalizedIdentityJson: jsonb('normalized_identity_json')
      .notNull()
      .$type<Record<string, unknown>>()
      .default({}),
    claimsJson: jsonb('claims_json').notNull().$type<Record<string, unknown>>().default({}),
    canonicalKey: text('canonical_key'),
    contentHash: text('content_hash'),
    lastSnapshotId: uuid('last_snapshot_id').references(() => catalogSnapshots.id, {
      onDelete: 'set null',
    }),
    matchedPhoneId: uuid('matched_phone_id').references(() => phones.id, { onDelete: 'set null' }),
    decision: catalogCandidateDecisionEnum('decision'),
    status: catalogCandidateStatusEnum('status').notNull().default('discovered'),
    confidence: numeric('confidence', { precision: 3, scale: 2 }),
    issueCodes: text('issue_codes')
      .array()
      .notNull()
      .default(sql`'{}'`),
    attempts: integer('attempts').notNull().default(0),
    seenCount: integer('seen_count').notNull().default(1),
    retryAfter: timestamp('retry_after', { withTimezone: true }),
    lastDecisionAt: timestamp('last_decision_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('catalog_candidates_stable_key_uniq').on(t.stableKey),
    unique('catalog_candidates_source_external_uniq').on(t.sourceKey, t.externalId),
    index('catalog_candidates_status_idx').on(t.status),
    index('catalog_candidates_canonical_key_idx').on(t.canonicalKey),
    index('catalog_candidates_retry_idx').on(t.retryAfter),
    index('catalog_candidates_matched_phone_idx').on(t.matchedPhoneId),
  ],
);

export const phoneIdentities = pgTable(
  'phone_identities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    sourceKey: text('source_key').notNull(),
    externalId: text('external_id').notNull(),
    url: text('url'),
    identityType: phoneIdentityTypeEnum('identity_type').notNull(),
    confidence: numeric('confidence', { precision: 3, scale: 2 }).notNull().default('1.00'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('phone_identities_source_external_uniq').on(t.sourceKey, t.externalId),
    unique('phone_identities_type_value_uniq').on(t.identityType, t.externalId),
    index('phone_identities_phone_idx').on(t.phoneId),
  ],
);

export const phoneConfigurations = pgTable(
  'phone_configurations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    region: text('region'),
    modelNumber: text('model_number'),
    sku: text('sku'),
    gtin: text('gtin'),
    ramGb: integer('ram_gb'),
    storageGb: integer('storage_gb'),
    color: text('color'),
    networkVariant: text('network_variant'),
    marketVariant: text('market_variant'),
    simVariant: text('sim_variant'),
    priceAmount: numeric('price_amount', { precision: 10, scale: 2 }),
    priceCurrency: text('price_currency'),
    availabilityStatus: text('availability_status'),
    sourceKey: text('source_key'),
    sourceUrl: text('source_url'),
    confidence: numeric('confidence', { precision: 3, scale: 2 }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('phone_configs_natural_uniq').on(
      t.phoneId,
      t.region,
      t.modelNumber,
      t.marketVariant,
      t.ramGb,
      t.storageGb,
      t.color,
    ),
    index('phone_configs_phone_idx').on(t.phoneId),
  ],
);

export const catalogSourceClaims = pgTable(
  'catalog_source_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id').references(() => catalogCandidates.id, {
      onDelete: 'set null',
    }),
    sourceKey: text('source_key').notNull(),
    sourceUrl: text('source_url'),
    fieldPath: text('field_path').notNull(),
    valueJson: jsonb('value_json').notNull().$type<unknown>(),
    unit: text('unit'),
    confidence: numeric('confidence', { precision: 3, scale: 2 }),
    trustWeight: numeric('trust_weight', { precision: 3, scale: 2 }),
    contentHash: text('content_hash'),
    isCurrent: boolean('is_current').notNull().default(true),
    isDisputed: boolean('is_disputed').notNull().default(false),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull().defaultNow(),
    rawSnapshotRef: text('raw_snapshot_ref'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('catalog_claims_phone_field_idx').on(t.phoneId, t.fieldPath),
    index('catalog_claims_candidate_idx').on(t.candidateId),
    index('catalog_claims_current_idx').on(t.isCurrent),
  ],
);

export const phoneMediaAssets = pgTable(
  'phone_media_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    sourceKey: text('source_key'),
    originUrl: text('origin_url'),
    storagePath: text('storage_path'),
    publicUrl: text('public_url'),
    sha256: text('sha256').notNull(),
    perceptualHash: text('perceptual_hash'),
    mimeType: text('mime_type'),
    width: integer('width'),
    height: integer('height'),
    bytes: integer('bytes'),
    license: text('license'),
    licenseUrl: text('license_url'),
    attribution: text('attribution'),
    rightsStatus: phoneMediaRightsStatusEnum('rights_status').notNull().default('unknown'),
    isPrimary: boolean('is_primary').notNull().default(false),
    status: phoneMediaAssetStatusEnum('status').notNull().default('active'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('phone_media_phone_sha_uniq').on(t.phoneId, t.sha256),
    index('phone_media_phone_primary_idx').on(t.phoneId, t.isPrimary),
    index('phone_media_status_idx').on(t.status),
  ],
);

export const catalogQualityIssues = pgTable(
  'catalog_quality_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id').references(() => catalogRuns.id, { onDelete: 'set null' }),
    candidateId: uuid('candidate_id').references(() => catalogCandidates.id, {
      onDelete: 'set null',
    }),
    phoneId: uuid('phone_id').references(() => phones.id, { onDelete: 'set null' }),
    severity: catalogIssueSeverityEnum('severity').notNull().default('warn'),
    code: text('code').notNull(),
    message: text('message').notNull(),
    fieldPath: text('field_path'),
    sourceKey: text('source_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('catalog_quality_issues_run_idx').on(t.runId),
    index('catalog_quality_issues_candidate_idx').on(t.candidateId),
    index('catalog_quality_issues_code_idx').on(t.code),
  ],
);

// ---------------------------------------------------------------------------
// Simple rate-limiter table. Cleaned by `pg_cron`.
// ---------------------------------------------------------------------------

export const rateLimits = pgTable(
  'rate_limits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    count: integer('count').notNull().default(1),
  },
  (t) => [uniqueIndex('rate_limits_key_window_uniq').on(t.key, t.windowStart)],
);

// ---------------------------------------------------------------------------
// Scheduled job heartbeat (Plan 35 WP-35). One row per finished run.
// ---------------------------------------------------------------------------

export const jobRuns = pgTable(
  'job_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobKey: text('job_key').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
    ok: boolean('ok').notNull(),
    detail: jsonb('detail').notNull().default({}),
  },
  (t) => [index('job_runs_key_finished_idx').on(t.jobKey, t.finishedAt)],
);

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

export const phonesRelations = relations(phones, ({ many }) => ({
  sources: many(sources),
  chunks: many(chunks),
  aspects: many(aspects),
  aliases: many(phoneAliases),
  sourceLinks: many(sourcePhoneLinks),
  crawlQueue: many(crawlQueue),
  scorecardRuns: many(scorecardRuns),
  identities: many(phoneIdentities),
  configurations: many(phoneConfigurations),
  catalogClaims: many(catalogSourceClaims),
  mediaAssets: many(phoneMediaAssets),
  catalogQualityIssues: many(catalogQualityIssues),
  regionalDetails: many(phoneRegionalDetails),
}));

export const sourcesRelations = relations(sources, ({ one, many }) => ({
  phone: one(phones, { fields: [sources.phoneId], references: [phones.id] }),
  chunks: many(chunks),
  phoneLinks: many(sourcePhoneLinks),
}));

export const phoneAliasesRelations = relations(phoneAliases, ({ one }) => ({
  phone: one(phones, { fields: [phoneAliases.phoneId], references: [phones.id] }),
}));

export const sourcePhoneLinksRelations = relations(sourcePhoneLinks, ({ one }) => ({
  source: one(sources, { fields: [sourcePhoneLinks.sourceId], references: [sources.id] }),
  phone: one(phones, { fields: [sourcePhoneLinks.phoneId], references: [phones.id] }),
}));

export const crawlQueueRelations = relations(crawlQueue, ({ one }) => ({
  phone: one(phones, { fields: [crawlQueue.phoneId], references: [phones.id] }),
}));

export const chunksRelations = relations(chunks, ({ one }) => ({
  source: one(sources, { fields: [chunks.sourceId], references: [sources.id] }),
  phone: one(phones, { fields: [chunks.phoneId], references: [phones.id] }),
}));

export const aspectsRelations = relations(aspects, ({ one }) => ({
  phone: one(phones, { fields: [aspects.phoneId], references: [phones.id] }),
  definition: one(aspectDefinitions, {
    fields: [aspects.aspectDefinitionId],
    references: [aspectDefinitions.id],
  }),
}));

export const scorecardRunsRelations = relations(scorecardRuns, ({ one }) => ({
  phone: one(phones, { fields: [scorecardRuns.phoneId], references: [phones.id] }),
}));

export const catalogCandidatesRelations = relations(catalogCandidates, ({ one, many }) => ({
  firstRun: one(catalogRuns, {
    fields: [catalogCandidates.firstRunId],
    references: [catalogRuns.id],
  }),
  lastRun: one(catalogRuns, {
    fields: [catalogCandidates.lastRunId],
    references: [catalogRuns.id],
  }),
  snapshot: one(catalogSnapshots, {
    fields: [catalogCandidates.lastSnapshotId],
    references: [catalogSnapshots.id],
  }),
  matchedPhone: one(phones, {
    fields: [catalogCandidates.matchedPhoneId],
    references: [phones.id],
  }),
  claims: many(catalogSourceClaims),
  qualityIssues: many(catalogQualityIssues),
}));

export const phoneIdentitiesRelations = relations(phoneIdentities, ({ one }) => ({
  phone: one(phones, { fields: [phoneIdentities.phoneId], references: [phones.id] }),
}));

export const phoneConfigurationsRelations = relations(phoneConfigurations, ({ one }) => ({
  phone: one(phones, { fields: [phoneConfigurations.phoneId], references: [phones.id] }),
}));

export const catalogSourceClaimsRelations = relations(catalogSourceClaims, ({ one }) => ({
  phone: one(phones, { fields: [catalogSourceClaims.phoneId], references: [phones.id] }),
  candidate: one(catalogCandidates, {
    fields: [catalogSourceClaims.candidateId],
    references: [catalogCandidates.id],
  }),
}));

export const phoneMediaAssetsRelations = relations(phoneMediaAssets, ({ one }) => ({
  phone: one(phones, { fields: [phoneMediaAssets.phoneId], references: [phones.id] }),
}));

export const catalogQualityIssuesRelations = relations(catalogQualityIssues, ({ one }) => ({
  run: one(catalogRuns, { fields: [catalogQualityIssues.runId], references: [catalogRuns.id] }),
  candidate: one(catalogCandidates, {
    fields: [catalogQualityIssues.candidateId],
    references: [catalogCandidates.id],
  }),
  phone: one(phones, { fields: [catalogQualityIssues.phoneId], references: [phones.id] }),
}));

export const recommendationClientsRelations = relations(recommendationClients, ({ many }) => ({
  sessions: many(recommendationSessions),
}));

export const recommendationSessionsRelations = relations(
  recommendationSessions,
  ({ one, many }) => ({
    client: one(recommendationClients, {
      fields: [recommendationSessions.clientId],
      references: [recommendationClients.id],
    }),
    turns: many(recommendationTurns),
    shares: many(recommendationShares),
  }),
);

export const recommendationTurnsRelations = relations(recommendationTurns, ({ one, many }) => ({
  session: one(recommendationSessions, {
    fields: [recommendationTurns.sessionId],
    references: [recommendationSessions.id],
  }),
  feedback: many(recommendationFeedback),
}));

export const recommendationSharesRelations = relations(recommendationShares, ({ one }) => ({
  session: one(recommendationSessions, {
    fields: [recommendationShares.sessionId],
    references: [recommendationSessions.id],
  }),
}));

// ---------------------------------------------------------------------------
// Regional Pricing & Catalog Customization
// ---------------------------------------------------------------------------

export const phoneRegionalDetails = pgTable(
  'phone_regional_details',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    countryCode: text('country_code').notNull(),
    price: numeric('price', { precision: 12, scale: 2 }),
    currency: text('currency').notNull(),
    isAvailable: boolean('is_available').notNull().default(true),
    officialUrl: text('official_url'),
    priceSource: text('price_source').notNull().default('catalog_pipeline'),
    isEstimated: boolean('is_estimated').notNull().default(false),
    exchangeRateUsed: numeric('exchange_rate_used', { precision: 10, scale: 6 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('phone_regional_details_phone_country_uniq').on(t.phoneId, t.countryCode),
    index('phone_regional_details_country_available_idx').on(t.countryCode, t.isAvailable),
    index('phone_regional_details_phone_idx').on(t.phoneId),
  ],
);

export const phoneRegionalDetailsRelations = relations(phoneRegionalDetails, ({ one }) => ({
  phone: one(phones, {
    fields: [phoneRegionalDetails.phoneId],
    references: [phones.id],
  }),
}));

export const exchangeRates = pgTable(
  'exchange_rates',
  {
    baseCurrency: text('base_currency').notNull(),
    quoteCurrency: text('quote_currency').notNull(),
    rate: numeric('rate', { precision: 14, scale: 8 }).notNull(),
    source: text('source').notNull().default('open.er-api.com'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('exchange_rates_pair_uniq').on(t.baseCurrency, t.quoteCurrency)],
);

// `boolean` is now referenced by `domain_profiles.robots_respected`.
// No placeholder needed anymore.

// ---------------------------------------------------------------------------
// System Evaluation & Benchmarking Telemetry
// ---------------------------------------------------------------------------

export const benchmarkRuns = pgTable(
  'benchmark_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    suiteName: text('suite_name').notNull(),
    tier: text('tier').notNull().default('L1_DATA_PLANE'),
    triggerSource: text('trigger_source').notNull().default('manual'),
    commitHash: text('commit_hash'),
    status: text('status').notNull().default('running'),
    totalTests: integer('total_tests').notNull().default(0),
    passedTests: integer('passed_tests').notNull().default(0),
    failedTests: integer('failed_tests').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    concurrencyVus: integer('concurrency_vus').notNull().default(1),
    metricsSummary: jsonb('metrics_summary'),
    config: jsonb('config'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('benchmark_runs_created_at_idx').on(t.createdAt),
    index('benchmark_runs_tier_idx').on(t.tier),
  ],
);

export const benchmarkResults = pgTable(
  'benchmark_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => benchmarkRuns.id, { onDelete: 'cascade' }),
    testCaseId: text('test_case_id').notNull(),
    category: text('category').notNull(),
    inputQuery: text('input_query').notNull(),
    status: text('status').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    scores: jsonb('scores'),
    tracePayload: jsonb('trace_payload'),
    errorDetails: text('error_details'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('benchmark_results_run_id_idx').on(t.runId),
    index('benchmark_results_status_idx').on(t.status),
  ],
);

export const benchmarkRunsRelations = relations(benchmarkRuns, ({ many }) => ({
  results: many(benchmarkResults),
}));

export const benchmarkResultsRelations = relations(benchmarkResults, ({ one }) => ({
  run: one(benchmarkRuns, {
    fields: [benchmarkResults.runId],
    references: [benchmarkRuns.id],
  }),
}));

// ---------------------------------------------------------------------------
// --- plan25: WP-01 ---
// Multi-user: accounts, metering, credits, subscriptions, billing inbox.
// See docs/ImplementationPlans/25.*.md section 6. Names here MUST match the
// SQL functions in drizzle/migrations/0013_*.sql.
// ---------------------------------------------------------------------------

export const leaseStatusEnum = pgEnum('lease_status', [
  'reserved',
  'committed',
  'refunded',
  'expired',
  'no_charge',
]);

export const chargeSourceEnum = pgEnum('charge_source', [
  'daily_free',
  'anon_free',
  'subscription',
  'credit',
  'byok',
]);

export const ledgerKindEnum = pgEnum('ledger_kind', [
  'purchase',
  'subscription_grant',
  'consume',
  'refund',
  'promo',
  'admin_adjustment',
  'payment_reversal',
]);

export const billingEventStatusEnum = pgEnum('billing_event_status', [
  'received',
  'processing',
  'processed',
  'failed',
  'ignored',
]);

export const orderStatusEnum = pgEnum('order_status', [
  'pending',
  'paid',
  'failed',
  'refunded',
  'partially_refunded',
  'disputed',
]);

export const userProfiles = pgTable(
  'user_profiles',
  {
    id: uuid('id').primaryKey(), // equals auth.users.id; no FK on purpose
    email: text('email').notNull(),
    emailNormalized: text('email_normalized').notNull(),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    dateOfBirth: date('date_of_birth'),
    country: text('country'),
    locale: text('locale'),
    termsVersion: text('terms_version'),
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
    marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
    status: text('status')
      .$type<'active' | 'suspended' | 'pending_deletion'>()
      .notNull()
      .default('active'),
    billingHold: boolean('billing_hold').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    deletionRequestedAt: timestamp('deletion_requested_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('user_profiles_email_norm_uniq').on(t.emailNormalized),
    check(
      'user_profiles_status_chk',
      sql`${t.status} in ('active','suspended','pending_deletion')`,
    ),
  ],
);

export const usageCounters = pgTable(
  'usage_counters',
  {
    subjectKind: text('subject_kind').$type<'user' | 'device' | 'ip'>().notNull(),
    subjectId: text('subject_id').notNull(),
    usageDate: date('usage_date', { mode: 'string' }).notNull(),
    freeUsed: integer('free_used').notNull().default(0),
    anonUsed: integer('anon_used').notNull().default(0),
    totalUsed: integer('total_used').notNull().default(0),
    byokUsed: integer('byok_used').notNull().default(0),
    clarifyUsed: integer('clarify_used').notNull().default(0),
    usersSeen: integer('users_seen').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.subjectKind, t.subjectId, t.usageDate] }),
    check('usage_counters_kind_chk', sql`${t.subjectKind} in ('user','device','ip')`),
    check(
      'usage_counters_nonneg_chk',
      sql`${t.freeUsed} >= 0 and ${t.anonUsed} >= 0 and ${t.totalUsed} >= 0 and ${t.byokUsed} >= 0 and ${t.clarifyUsed} >= 0 and ${t.usersSeen} >= 0`,
    ),
    index('usage_counters_date_idx').on(t.usageDate), // prune job
  ],
);

export const creditWallets = pgTable('credit_wallets', {
  userId: uuid('user_id').primaryKey(),
  balance: integer('balance').notNull().default(0), // may go negative after a payment reversal
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    delta: integer('delta').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    kind: ledgerKindEnum('kind').notNull(),
    refType: text('ref_type'),
    refId: text('ref_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('credit_ledger_idem_uniq').on(t.idempotencyKey),
    index('credit_ledger_user_created_idx').on(t.userId, t.createdAt.desc()),
    check('credit_ledger_delta_chk', sql`${t.delta} <> 0`),
  ],
);

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    provider: text('provider').notNull(),
    providerSubscriptionId: text('provider_subscription_id').notNull(),
    planCode: text('plan_code').notNull(),
    status: text('status').notNull(), // provider status string, mirrored
    includedQueries: integer('included_queries').notNull(),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }).notNull(),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }).notNull(),
    entitledUntil: timestamp('entitled_until', { withTimezone: true }), // computed by sync, the ONLY column the reserve function reads for access
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    providerEventAt: timestamp('provider_event_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('subscriptions_provider_sub_uniq').on(t.provider, t.providerSubscriptionId),
    index('subscriptions_user_entitled_idx').on(t.userId, t.entitledUntil),
    check('subscriptions_included_chk', sql`${t.includedQueries} >= 0`),
  ],
);

export const subscriptionUsage = pgTable(
  'subscription_usage',
  {
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    used: integer('used').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.subscriptionId, t.periodStart] }),
    check('subscription_usage_used_chk', sql`${t.used} >= 0`),
  ],
);

export const queryLeases = pgTable(
  'query_leases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull(),
    userId: uuid('user_id'),
    deviceId: text('device_id').notNull(),
    ipKey: text('ip_key'),
    route: text('route').notNull(),
    chargeSource: chargeSourceEnum('charge_source').notNull(),
    status: leaseStatusEnum('status').notNull().default('reserved'),
    usageDate: date('usage_date', { mode: 'string' }).notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }),
    reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    settleReason: text('settle_reason'),
    traceId: text('trace_id'),
    model: text('model'),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    latencyMs: integer('latency_ms'),
    cacheHit: boolean('cache_hit'),
    costMicros: integer('cost_micros'),
  },
  (t) => [
    uniqueIndex('query_leases_device_request_uniq').on(t.deviceId, t.requestId),
    index('query_leases_open_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'reserved'`),
    index('query_leases_user_idx')
      .on(t.userId, t.reservedAt.desc())
      .where(sql`${t.userId} is not null`),
    index('query_leases_reserved_at_idx').on(t.reservedAt),
  ],
);

export const usageDailyRollup = pgTable(
  'usage_daily_rollup',
  {
    usageDate: date('usage_date', { mode: 'string' }).notNull(),
    route: text('route').notNull(),
    chargeSource: chargeSourceEnum('charge_source').notNull(),
    status: leaseStatusEnum('status').notNull(),
    leases: integer('leases').notNull(),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    costMicros: integer('cost_micros').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.usageDate, t.route, t.chargeSource, t.status] })],
);

export const billingCustomers = pgTable(
  'billing_customers',
  {
    userId: uuid('user_id').notNull(),
    provider: text('provider').notNull(),
    providerCustomerId: text('provider_customer_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.provider] }),
    uniqueIndex('billing_customers_provider_cust_uniq').on(t.provider, t.providerCustomerId),
  ],
);

export const billingOrders = pgTable(
  'billing_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    provider: text('provider').notNull(),
    providerCheckoutId: text('provider_checkout_id').notNull(),
    providerPaymentId: text('provider_payment_id'),
    productCode: text('product_code').notNull(),
    credits: integer('credits').notNull().default(0),
    amountMinor: integer('amount_minor').notNull(),
    currency: text('currency').notNull(),
    status: orderStatusEnum('status').notNull().default('pending'),
    refundedMinor: integer('refunded_minor').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('billing_orders_provider_checkout_uniq').on(t.provider, t.providerCheckoutId),
    index('billing_orders_user_created_idx').on(t.userId, t.createdAt.desc()),
    index('billing_orders_payment_idx').on(t.provider, t.providerPaymentId),
  ],
);

export const billingEvents = pgTable(
  'billing_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    status: billingEventStatusEnum('status').notNull().default('received'),
    attempts: integer('attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    livemode: boolean('livemode').notNull().default(false),
    refs: jsonb('refs').$type<Record<string, unknown>>().notNull().default({}), // object ids only, never payloads
    error: text('error'),
    providerCreatedAt: timestamp('provider_created_at', { withTimezone: true }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('billing_events_provider_event_uniq').on(t.provider, t.eventId),
    index('billing_events_pending_idx')
      .on(t.receivedAt)
      .where(sql`${t.status} in ('received','processing','failed')`),
  ],
);

export const abuseBlocks = pgTable(
  'abuse_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind')
      .$type<'email_domain' | 'email_normalized' | 'ip_key' | 'device' | 'user'>()
      .notNull(),
    value: text('value').notNull(),
    reason: text('reason'),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('abuse_blocks_kind_value_uniq').on(t.kind, t.value)],
);

export const platformFlags = pgTable('platform_flags', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text('updated_by'),
});

export const accountRequests = pgTable(
  'account_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    kind: text('kind').$type<'export' | 'delete'>().notNull(),
    status: text('status')
      .$type<'pending' | 'completed' | 'canceled' | 'failed'>()
      .notNull()
      .default('pending'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    executeAfter: timestamp('execute_after', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('account_requests_due_idx')
      .on(t.executeAfter)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const subscriptionsRelations = relations(subscriptions, ({ many }) => ({
  usage: many(subscriptionUsage),
}));

export const subscriptionUsageRelations = relations(subscriptionUsage, ({ one }) => ({
  subscription: one(subscriptions, {
    fields: [subscriptionUsage.subscriptionId],
    references: [subscriptions.id],
  }),
}));

// ---------------------------------------------------------------------------
// System Health Ledger — low-overhead operational integrity cache (Plan 31 WP-09).
// ---------------------------------------------------------------------------

export const systemHealthLedger = pgTable(
  'system_health_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auditKey: text('audit_key').notNull().unique(),
    status: text('status').notNull(), // 'pass', 'warn', 'fail'
    metricValue: jsonb('metric_value').notNull().$type<Record<string, unknown>>(),
    executedAt: timestamp('executed_at', { withTimezone: true }).notNull().defaultNow(),
    executionMs: integer('execution_ms').notNull(),
  },
  (t) => [index('system_health_ledger_key_idx').on(t.auditKey)],
);

/** Opt-in price-drop and new-review alerts (migration 0027, Plan 35 WP-43). */
export const phoneAlerts = pgTable(
  'phone_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    phoneId: uuid('phone_id')
      .notNull()
      .references(() => phones.id, { onDelete: 'cascade' }),
    countryCode: text('country_code').notNull(),
    lastPrice: numeric('last_price', { precision: 12, scale: 2 }),
    lastCurrency: text('last_currency'),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('phone_alerts_user_phone_uniq').on(t.userId, t.phoneId)],
);
