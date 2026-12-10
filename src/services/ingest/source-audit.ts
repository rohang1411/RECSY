/**
 * Planning for the stored-source audit (Plan 35 WP-27).
 *
 * Purpose: decide, without touching a database, which stored chunks should get a flag, so the audit script is a thin
 *   loop and the decisions are unit-tested.
 * Contents: `planConflictFlags`, `planSignalFlags`, types `AuditChunk`, `FlagPatch`.
 * Notes: flags only ever get added (the script merges a patch into the stored metadata with a JSON `||`). A reviewer's `quarantineCleared` override is never overwritten, and a flag set by
 *   another check is never removed. `planSignalFlags` rebuilds a source's text from its chunks, which is a
 *   weaker input than the original body (chunks may skip text), so it can miss a disclosure that ingest would catch.
 * Used by: `scripts/sources-audit.ts`.
 */
import type { PhoneSpec } from '@/features/phones/schema';
import { findSpecConflicts, type SpecConflict } from '../retrieval/source-conflicts';
import { annotateChunks } from './source-signals';

export interface AuditChunk {
  readonly id: string;
  readonly sourceId: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface FlagPatch {
  readonly chunkId: string;
  readonly patch: Readonly<Record<string, unknown>>;
}

const SPONSOR_KEYS = ['sponsored', 'sponsorEvidence', 'affiliate'] as const;
const INJECTION_KEYS = ['quarantined', 'quarantineReason', 'quarantineEvidence'] as const;

/** Chunks whose text contradicts the catalog spec of their phone. One patch per chunk with at least one conflict. */
export function planConflictFlags(
  chunks: readonly AuditChunk[],
  phone: { readonly model: string; readonly spec: PhoneSpec },
): Array<FlagPatch & { readonly conflicts: SpecConflict[] }> {
  const out: Array<FlagPatch & { readonly conflicts: SpecConflict[] }> = [];
  for (const chunk of chunks) {
    if (chunk.metadata.quarantineCleared === true) continue;
    const conflicts = findSpecConflicts(chunk.text, phone.model, phone.spec);
    if (conflicts.length === 0) continue;
    const first = conflicts[0]!;
    out.push({
      chunkId: chunk.id,
      conflicts,
      patch: {
        quarantined: true,
        quarantineReason: 'spec_conflict',
        quarantineEvidence: `${first.key}: text says ${first.value}, catalog says ${first.specValue}: ${first.sentence.slice(0, 200)}`,
      },
    });
  }
  return out;
}

/** Sponsorship and model-addressing flags for the chunks of one source, using the ingest-time detectors. */
export function planSignalFlags(
  chunksOfSource: readonly AuditChunk[],
  mode: 'sponsorship' | 'injection',
): FlagPatch[] {
  const ordered = [...chunksOfSource].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const body = ordered.map((c) => c.text).join('\n');
  const annotated = annotateChunks(
    ordered.map((c) => ({ ...c, metadata: {} as Record<string, unknown> })),
    body,
  );
  const keys: readonly string[] = mode === 'sponsorship' ? SPONSOR_KEYS : INJECTION_KEYS;
  const out: FlagPatch[] = [];
  ordered.forEach((chunk, i) => {
    const meta = annotated[i]!.metadata ?? {};
    const patch: Record<string, unknown> = {};
    for (const key of keys) if (key in meta) patch[key] = meta[key];
    if (mode === 'injection' && chunk.metadata.quarantineCleared === true) return;
    // Skip when the stored metadata already carries exactly these values.
    const changed = Object.entries(patch).some(([k, v]) => chunk.metadata[k] !== v);
    if (Object.keys(patch).length > 0 && changed) out.push({ chunkId: chunk.id, patch });
  });
  return out;
}
