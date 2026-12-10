#!/usr/bin/env tsx
/**
 * Re-embed chunks whose vector was not made from the current template (Plan 35 WP-20).
 *
 * Contents: one command, `pnpm ingest:reembed [--limit=N] [--batch=50] [--dry-run]`.
 *
 * Notes: after migration 0022, `chunks.text` is the raw excerpt and rows that never had a preamble are tagged
 * `legacy-raw`. This script rebuilds the template preamble from the phone and source, embeds preamble + raw
 * excerpt in batches (embedding calls only, no LLM generation), and writes the vector, the preamble, the raw
 * excerpt, `text` and `embedding_version = ctx-template-v1`. It resumes by construction (updated rows no longer
 * match) and is safe to stop. `--dry-run` only counts. A script, not `src/`, so it reads `process.env` through
 * the loaded environment; it needs `DATABASE_URL` and a Gemini key.
 *
 * Used by: `pnpm ingest:reembed`.
 */
import { and, eq, ne } from 'drizzle-orm';

import { getDb } from '@/services/db/client';
import { chunks, phones, sources } from '@/services/db/schema';
import { ChunkEmbedder } from '@/services/ingest/embedder';
import { buildReembedInput, CHUNK_EMBEDDING_VERSION } from '@/services/ingest/chunking';
import { getLlm } from '@/services/llm';

const args = process.argv.slice(2);
const opt = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const out = (s: string) => process.stdout.write(`${s}\n`);

async function main() {
  const limit = Number(opt('limit') ?? Infinity);
  const batch = Number(opt('batch') ?? 50);
  const dry = args.includes('--dry-run');
  const db = getDb();
  const embedder = new ChunkEmbedder(getLlm());
  let done = 0;
  for (;;) {
    const take = Math.min(batch, limit - done);
    if (take <= 0) break;
    const rows = await db
      .select({
        id: chunks.id,
        text: chunks.text,
        rawExcerpt: chunks.rawExcerpt,
        contextualPreamble: chunks.contextualPreamble,
        startTs: chunks.startTs,
        phoneBrand: phones.brand,
        phoneModel: phones.model,
        sourceAuthor: sources.author,
        sourceChannel: sources.channel,
        sourceType: sources.type,
        sourceTitle: sources.title,
      })
      .from(chunks)
      .innerJoin(phones, eq(phones.id, chunks.phoneId))
      .innerJoin(sources, eq(sources.id, chunks.sourceId))
      .where(and(ne(chunks.embeddingVersion, CHUNK_EMBEDDING_VERSION), eq(chunks.status, 'active')))
      .limit(take);
    if (rows.length === 0) break;
    if (dry) {
      out(`${rows.length}+ chunks need re-embedding (dry run, stopping after the first batch)`);
      return;
    }
    const inputs = rows.map((r) => buildReembedInput({ ...r, sourceType: String(r.sourceType) }));
    const result = await embedder.embedAll(inputs.map((i) => i.embeddingText));
    for (let i = 0; i < rows.length; i += 1) {
      await db
        .update(chunks)
        .set({
          text: inputs[i]!.rawExcerpt,
          rawExcerpt: inputs[i]!.rawExcerpt,
          contextualPreamble: inputs[i]!.preamble,
          embedding: result.embeddings[i]!,
          embeddingModel: result.model,
          embeddingVersion: CHUNK_EMBEDDING_VERSION,
        })
        .where(eq(chunks.id, rows[i]!.id));
    }
    done += rows.length;
    out(`re-embedded ${done}`);
  }
  out(`Done: ${done} chunks re-embedded.`);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
