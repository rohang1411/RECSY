#!/usr/bin/env tsx
/**
 * Does the phone-filtered vector search return what it should? (Plan 35 WP-33)
 *
 * Contents: `pnpm vector:plan-check [--k=30] [--phones=40] [--seed=1]`. Read-only.
 *
 * Notes: needs `DATABASE_URL` (a read-only role is enough), no LLM. For a sample of phones (the ones with the fewest
 * active chunks first, because those are the ones an approximate filtered search fails on, then a random rest) it
 * uses a stored chunk of a *different* phone as the query vector, which is the realistic case where the filter
 * removes most index candidates, and compares three searches: the production query as it is, the same with
 * `hnsw.iterative_scan = strict_order`, and an exact search (index scans off). It prints the pgvector version,
 * `hnsw.ef_search`, how many phones came back with fewer rows than `min(k, chunks)`, the recall of each search against
 * the exact one, and whether the plan used the HNSW index. The iterative setting needs pgvector 0.8.0 or later; on an
 * older server that part is skipped and reported. Nothing is changed in the database. The result decides
 * `PGVECTOR_ITERATIVE_SCAN` (see docs/eval/README.md); it is a count of this database, not a quality metric.
 *
 * Used by: `pnpm vector:plan-check`.
 */
import { getPostgres } from '@/services/db/client';
import {
  planUsesHnsw,
  summarizePlanCheck,
  type PhoneProbe,
} from '@/services/retrieval/vector-plan';

const args = process.argv.slice(2);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function main() {
  const k = Number(opt('k') ?? 30);
  const wanted = Number(opt('phones') ?? 40);
  const rand = mulberry(Number(opt('seed') ?? 1));
  const sql = getPostgres();

  const [ext] = await sql<{ extversion: string }[]>`
    SELECT extversion FROM pg_extension WHERE extname = 'vector'`;
  const [efRow] = await sql<{ ef: string }[]>`SELECT current_setting('hnsw.ef_search') AS ef`;
  if (!ext || !efRow) throw new Error('pgvector is not installed in this database');
  const extversion = ext.extversion;
  const ef = efRow.ef;
  const [major, minor] = extversion.split('.').map(Number) as [number, number];
  const iterativeSupported = major > 0 || minor >= 8;
  out(
    `pgvector ${extversion}, hnsw.ef_search ${ef}, iterative scan ${iterativeSupported ? 'supported' : 'NOT supported'}`,
  );

  const [size] = await sql<
    { db: string }[]
  >`SELECT pg_size_pretty(pg_database_size(current_database())) AS db`;
  const tables = await sql<{ name: string; total: string; index: string }[]>`
    SELECT relname AS name, pg_size_pretty(pg_total_relation_size(c.oid)) AS total,
           pg_size_pretty(pg_indexes_size(c.oid)) AS index
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 6`;
  out(
    `database size ${size?.db ?? 'unknown'} (compare with your Supabase tier's limit; egress is on the Supabase usage page)`,
  );
  for (const t of tables) out(`  ${t.name.padEnd(24)} total ${t.total}, indexes ${t.index}`);

  const phones = await sql<{ phone_id: string; n: number }[]>`
    SELECT phone_id, count(*)::int AS n FROM chunks WHERE status = 'active' GROUP BY phone_id`;
  if (phones.length < 2) throw new Error('Need chunks for at least two phones');
  const byCount = [...phones].sort((a, b) => a.n - b.n);
  const sample = [
    ...byCount.slice(0, Math.ceil(wanted / 2)),
    ...byCount
      .slice(Math.ceil(wanted / 2))
      .map((p) => ({ p, r: rand() }))
      .sort((a, b) => a.r - b.r)
      .slice(0, Math.floor(wanted / 2))
      .map((x) => x.p),
  ];

  const query = (phoneId: string, vec: string, mode: 'default' | 'iterative' | 'exact') =>
    sql.begin(async (tx) => {
      if (mode === 'iterative')
        await tx`SELECT set_config('hnsw.iterative_scan', 'strict_order', true)`;
      if (mode === 'exact') await tx`SELECT set_config('enable_indexscan', 'off', true)`;
      const rows = await tx<{ id: string }[]>`
        SELECT c.id FROM chunks c JOIN sources s ON s.id = c.source_id
         WHERE c.phone_id = ${phoneId} AND s.status = 'active' AND c.status = 'active'
         ORDER BY c.embedding <=> ${vec}::vector LIMIT ${k}`;
      return rows.map((r) => r.id);
    });

  const probes: PhoneProbe[] = [];
  for (const { phone_id: phoneId, n } of sample) {
    const [probe] = await sql<{ v: string }[]>`
      SELECT embedding::text AS v FROM chunks
       WHERE phone_id <> ${phoneId} AND status = 'active' ORDER BY random() LIMIT 1`;
    if (!probe) continue;
    const plan = await sql.begin(async (tx) => {
      const rows = await tx.unsafe(
        `EXPLAIN SELECT c.id FROM chunks c JOIN sources s ON s.id = c.source_id
          WHERE c.phone_id = $1 AND s.status = 'active' AND c.status = 'active'
          ORDER BY c.embedding <=> $2::vector LIMIT ${k}`,
        [phoneId, probe.v],
      );
      return rows.map((r) => String((r as Record<string, unknown>)['QUERY PLAN']));
    });
    probes.push({
      phoneId,
      activeChunks: n,
      defaultIds: await query(phoneId, probe.v, 'default'),
      iterativeIds: iterativeSupported ? await query(phoneId, probe.v, 'iterative') : null,
      exactIds: await query(phoneId, probe.v, 'exact'),
      defaultUsesHnsw: planUsesHnsw(plan),
    });
  }

  const s = summarizePlanCheck(probes, k);
  const pct = (v: number | null) => (v === null ? 'not measured' : `${(v * 100).toFixed(1)}%`);
  out(`${s.phones} phones probed with k=${k} (query vector from another phone)`);
  out(`plan used the HNSW index for ${s.defaultUsesHnswCount} of ${s.phones}`);
  out(
    `returned fewer rows than min(k, chunks): default ${s.defaultUnderfilled}, iterative ${s.iterativeUnderfilled ?? 'not tried'}`,
  );
  out(
    `recall against exact search: default ${pct(s.defaultMeanRecall)}, iterative ${pct(s.iterativeMeanRecall)}`,
  );
  out(
    s.defaultUnderfilled > 0 && iterativeSupported
      ? 'Underfilled results found: consider PGVECTOR_ITERATIVE_SCAN=strict_order.'
      : s.defaultUnderfilled > 0
        ? 'Underfilled results found and this pgvector is older than 0.8.0: upgrade the extension or raise hnsw.ef_search.'
        : 'No underfilled results in this sample: the setting is not needed for it.',
  );
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
