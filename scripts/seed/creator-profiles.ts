/**
 * Seed `creator_profiles` — the YouTube channels whose uploads we actively
 * monitor. This list is the source of truth: `source-watch` writes it to the
 * database on every run.
 *
 * Adding a channel: take the id from the channel's own page (the `channelId`
 * behind youtube.com/@handle), never from memory, and set `feedAuthor` to the
 * `<author><name>` of https://www.youtube.com/feeds/videos.xml?channel_id=...
 * A run reports a channel whose feed does not carry that name.
 *
 * Disabling a creator: set `status: 'disabled'`, or remove the entry. The row
 * is kept, so older sources stay attributable. A row disabled by hand in the
 * database stays disabled.
 */
import { and, eq, notInArray, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { creatorProfiles } from '../../src/services/db/schema';

export interface CreatorSeed {
  platform: 'youtube' | 'reddit' | 'article';
  externalId: string;
  handle: string;
  /** The `<author><name>` of the channel's feed; required for YouTube. */
  feedAuthor?: string;
  trustWeight: string;
  notes?: string;
  status?: 'active' | 'disabled';
}

export const CREATOR_SEEDS: readonly CreatorSeed[] = [
  // ─── 1. NARRATIVE, FLAGSHIP & LONG-TERM AUTHORITIES ───
  {
    platform: 'youtube',
    externalId: 'UCBJycsmduvYEL83R_U4JriQ',
    handle: 'MKBHD',
    feedAuthor: 'Marques Brownlee',
    trustWeight: '0.95',
    notes: 'Marques Brownlee — flagship launch reviews, blind camera brackets, annual awards.',
  },
  {
    platform: 'youtube',
    externalId: 'UCSOpcUkE-is7u7c4AkLgqTw',
    handle: 'MrMobile',
    feedAuthor: 'MrMobile [Michael Fisher]',
    trustWeight: '0.95',
    notes: 'Michael Fisher — gold standard of 6-month & 1-year reviews ("When the Hype Fades").',
  },
  {
    platform: 'youtube',
    externalId: 'UCVYamHliCI9rw1tHR1xbkfw',
    handle: 'Dave2D',
    feedAuthor: 'Dave2D',
    trustWeight: '0.92',
    notes: 'Dave Lee — minimalist, highly objective thermal curves, display calibration, aging.',
  },
  {
    platform: 'youtube',
    externalId: 'UCMiJRAwDNSNzuYeN2uWa0pA',
    handle: 'Mrwhosetheboss',
    feedAuthor: 'Mrwhosetheboss',
    trustWeight: '0.90',
    notes: 'Arun Maini — multi-phone battery drain endurance tests, blind camera showdowns.',
  },
  {
    platform: 'youtube',
    externalId: 'UCFfCqe7b9YiDk2ZiAG8UIGA',
    handle: 'FlossyCarter',
    feedAuthor: 'Flossy Carter',
    trustWeight: '0.88',
    notes:
      'Flossy Carter — daily driver "Real Reviews", 6-month follow-ups, durability & case wear.',
  },
  {
    platform: 'youtube',
    externalId: 'UCzlXf-yUIaOpOjEjPrOO9TA',
    handle: 'TheTechChap',
    feedAuthor: 'The Tech Chap',
    trustWeight: '0.88',
    notes: 'Tom Honeyands — camera shootouts, generational comparisons ("Is it still worth it?").',
  },
  {
    platform: 'youtube',
    externalId: 'UCIrrRLyFMVmmL9NDAU2obJA',
    handle: 'SuperSaf',
    feedAuthor: 'SuperSaf',
    trustWeight: '0.88',
    notes: 'Safwan Patel — side-by-side zoom, portrait & night mode head-to-head showdowns.',
  },
  {
    platform: 'youtube',
    externalId: 'UCG7J20LhUeLl6y_Emi7OJrA',
    handle: 'TheStudio',
    feedAuthor: 'The Studio',
    trustWeight: '0.88',
    notes: 'The Studio team — deep roundtable discussions on long-term daily driver durability.',
  },
  {
    platform: 'youtube',
    externalId: 'UCVlMUh4WsDQvOxCJJXmWwdw',
    handle: 'MatthewMoniz',
    feedAuthor: 'Matthew Moniz',
    trustWeight: '0.88',
    notes:
      'Matthew Moniz — sustained thermal throttling, battery longevity, cross-platform checks.',
  },
  {
    platform: 'youtube',
    externalId: 'UCaDBRJTQhIg_QhCkW7SxWGQ',
    handle: 'TheUnlockr',
    feedAuthor: 'TheUnlockr',
    trustWeight: '0.82',
    notes: 'Jon Rettinger — network cellular tests, launch-window comparisons.',
  },
  {
    platform: 'youtube',
    externalId: 'UCEcrRXW3oEYfUctetZTAWLw',
    handle: 'Waveform',
    feedAuthor: 'WVFRM Podcast',
    trustWeight: '0.85',
    notes: 'Waveform (WVFRM) podcast — conversational critiques of recent phones and updates.',
  },

  // ─── 2. SCIENTIFIC, LAB & STRESS-TESTING SPECIALISTS ───
  {
    platform: 'youtube',
    externalId: 'UChYU73igK5wQhWAXPh3X8PA',
    handle: 'PhoneBuff',
    feedAuthor: 'PhoneBuff',
    trustWeight: '0.95',
    notes: 'PhoneBuff — automated robotic arm speed tests & standardized robotic battery drain.',
  },
  {
    platform: 'youtube',
    externalId: 'UCrI6_31b1OHRE62BHTMYN0Q',
    handle: 'TechTablets',
    feedAuthor: 'TechTablets',
    trustWeight: '0.90',
    notes: 'TechTablets (Chris) — deep lab logs, thermals, display PWM, global ROM imports.',
  },
  {
    platform: 'youtube',
    externalId: 'UCWFKCr40YwOZQx8FHU_ZqqQ',
    handle: 'JerryRigEverything',
    feedAuthor: 'JerryRigEverything',
    trustWeight: '0.90',
    notes: 'Zack Nelson — Mohs hardness scratch test, frame bend test, structural durability.',
  },
  {
    platform: 'youtube',
    externalId: 'UCNi3K9HUzuTmILZH0iGupkw',
    handle: 'Geekerwan',
    feedAuthor: 'Geekerwan',
    trustWeight: '0.94',
    notes: 'Geekerwan — silicon efficiency curves, GPU power throttling, memory architecture.',
  },
  {
    platform: 'youtube',
    externalId: 'UCXuqSBlHAE6Xw-yeJA0Tunw',
    handle: 'LinusTechTips',
    feedAuthor: 'Linus Tech Tips',
    trustWeight: '0.85',
    notes: 'LTT / ShortCircuit — hardware teardowns, lab display measurements, Linux/Android OS.',
  },

  // ─── 3. REGIONAL, MID-RANGE & VALUE/BATTERY CHAMPIONS ───
  {
    platform: 'youtube',
    externalId: 'UCvpfclapgcuJo0M_x65pfRw',
    handle: 'Beebom',
    feedAuthor: 'Beebom',
    trustWeight: '0.88',
    notes: 'Beebom — extreme multi-phone battery drain races, flagship killer value analyses.',
  },
  {
    platform: 'youtube',
    externalId: 'UCO2WJZKQoDW4Te6NHx4KfTg',
    handle: 'Geekyranjit',
    feedAuthor: 'Geekyranjit',
    trustWeight: '0.88',
    notes: 'Ranjit Kumar — practical Indian subcontinent daily reviews, 6-month follow-up tests.',
  },
  {
    platform: 'youtube',
    externalId: 'UCVLN0tY51ewH44wUtx3YZTA',
    handle: 'TechSpurt',
    feedAuthor: 'Tech Spurt',
    trustWeight: '0.85',
    notes: 'Tech Spurt — practical real-world testing, camera shoots, long-term battery reviews.',
  },
  {
    platform: 'youtube',
    externalId: 'UClVIlK8QHZ2PFkXF97bA0lg',
    handle: 'C4ETech',
    feedAuthor: 'C4ETech English',
    trustWeight: '0.82',
    notes: 'C4ETech — Asian/European phone variants, speed test comparisons, battery drain.',
  },
  {
    platform: 'youtube',
    externalId: 'UC-kFCSJLpxuJdgMnQz8Dvrg',
    handle: 'AndroidCentralYT',
    feedAuthor: 'Android Central',
    trustWeight: '0.82',
    notes: 'Android Central — long-term ecosystem updates and trade-off breakdowns.',
  },
  {
    platform: 'youtube',
    externalId: 'UCW6J17hZ_Vgr6cQgd_kHt5A',
    handle: 'MobileTechReview',
    feedAuthor: 'MobileTechReview',
    trustWeight: '0.88',
    notes:
      'Lisa Gade — in-depth professional hardware reviews, stylus/pen analysis, display color.',
  },
  {
    platform: 'youtube',
    externalId: 'UCGq7ov9-Xk9fkeQjeeXElkQ',
    handle: 'DannyWinget',
    feedAuthor: 'Danny Winget',
    trustWeight: '0.82',
    notes: 'Danny Winget — side-by-side zoom shootouts and camera comparisons.',
  },
  {
    platform: 'youtube',
    externalId: 'UCr6JcgG9eskEzL-k6TtL9EQ',
    handle: 'ZoneOfTech',
    feedAuthor: 'ZONEofTECH',
    trustWeight: '0.82',
    notes: 'Daniel Rotar — generational comparison roundups and design deep dives.',
  },

  // ─── 4. OFFICIAL TECH MEDIA VIDEO CHANNELS ───
  {
    platform: 'youtube',
    externalId: 'UCbLq9tsbo8peV22VxbDAfXA',
    handle: 'GSMArenaOfficial',
    feedAuthor: 'GSMArena Official',
    trustWeight: '0.92',
    notes: 'GSMArena Video — official video reviews directly aligned with lab benchmark charts.',
  },
  {
    platform: 'youtube',
    externalId: 'UCgyqtNWZmIxTx3b6OxTSALw',
    handle: 'AndroidAuthority',
    feedAuthor: 'Android Authority',
    trustWeight: '0.90',
    notes: 'Android Authority YT — long-term retrospective reviews and camera blind tests.',
  },
  {
    platform: 'youtube',
    externalId: 'UCddiUEpeqJcYeBxX1IVBKvQ',
    handle: 'TheVerge',
    feedAuthor: 'The Verge',
    trustWeight: '0.90',
    notes: 'The Verge Video — industrial design criticism, camera shootouts, societal impact.',
  },
  {
    platform: 'youtube',
    externalId: 'UCik8xvfR6s8GQ74QNEGNzwg',
    handle: 'TomsGuide',
    feedAuthor: "Tom's Guide",
    trustWeight: '0.85',
    notes: "Tom's Guide Video — display nit measurements and battery test comparisons.",
  },
  {
    platform: 'youtube',
    externalId: 'UC-6OW5aJYBFM33zXQlBKPNA',
    handle: 'Engadget',
    feedAuthor: 'Engadget',
    trustWeight: '0.85',
    notes: 'Engadget Video — hardware teardowns and editorial reviews.',
  },
  {
    platform: 'youtube',
    externalId: 'UCaFGDBmGK_jw66u3av2Ysjw',
    handle: 'MacRumors',
    feedAuthor: 'MacRumors',
    trustWeight: '0.85',
    notes: 'MacRumors Video — long-term iPhone wear, iOS battery life changes, durability.',
  },
  {
    platform: 'youtube',
    externalId: 'UChjRM_qQAaOAiLNbOGbYcRA',
    handle: '9to5Mac',
    feedAuthor: '9to5Mac',
    trustWeight: '0.85',
    notes: '9to5Mac Video — daily driver follow-ups and iPhone durability checks.',
  },
  {
    platform: 'youtube',
    externalId: 'UCzIO0iX4yKW2P4NkmmKq1PA',
    handle: '9to5Google',
    feedAuthor: '9to5Google',
    trustWeight: '0.85',
    notes: '9to5Google Video — Pixel feature drops, bug fix reports, camera evolution.',
  },
  {
    platform: 'youtube',
    externalId: 'UCN2R4A4J2M_VlohhH3Upt8w',
    handle: 'SamMobile',
    feedAuthor: 'SamMobile',
    trustWeight: '0.82',
    notes: 'SamMobile Video — Galaxy One UI update reviews, battery optimization tests.',
  },
  {
    platform: 'youtube',
    externalId: 'UCtZO3K2p8mqFwiKWb9k7fXA',
    handle: 'TechAltar',
    feedAuthor: 'TechAltar',
    trustWeight: '0.88',
    notes: 'Marton Barcza — macro mobile market economics, OEM strategic positioning.',
  },
];

export async function seedCreatorProfiles<
  TSchema extends Record<string, unknown> = Record<string, never>,
>(db: PostgresJsDatabase<TSchema>): Promise<{ upserted: number; disabledStale: number }> {
  if (CREATOR_SEEDS.length === 0) return { upserted: 0, disabledStale: 0 };
  const rows = CREATOR_SEEDS.map((s) => ({
    platform: s.platform,
    externalId: s.externalId,
    handle: s.handle,
    trustWeight: s.trustWeight,
    notes: s.notes ?? null,
    status: s.status ?? ('active' as const),
  }));
  const result = await db
    .insert(creatorProfiles)
    .values(rows)
    .onConflictDoUpdate({
      target: [creatorProfiles.platform, creatorProfiles.externalId],
      set: {
        handle: sql`excluded.handle`,
        trustWeight: sql`excluded.trust_weight`,
        notes: sql`excluded.notes`,
        // The seed can disable a channel; it does not switch a disabled one back on.
        status: sql`case when excluded.status = 'disabled' then excluded.status else ${creatorProfiles.status} end`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: creatorProfiles.id });

  // A channel that is no longer listed (dropped, or its id corrected) stops being polled.
  const stale = await db
    .update(creatorProfiles)
    .set({ status: 'disabled', updatedAt: sql`now()` })
    .where(
      and(
        eq(creatorProfiles.platform, 'youtube'),
        eq(creatorProfiles.status, 'active'),
        notInArray(
          creatorProfiles.externalId,
          CREATOR_SEEDS.map((seed) => seed.externalId),
        ),
      ),
    )
    .returning({ id: creatorProfiles.id });
  const disabledStale = stale.length;

  return { upserted: result.length, disabledStale };
}
