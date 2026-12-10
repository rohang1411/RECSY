import issues from '../../../fixtures/eval/source-quality-issues.json';
/** Reviewed exclusions only. This is not an automatic source-truth classifier. */
export const quarantinedChunkIds: ReadonlySet<string> = new Set(
  issues.issues
    .filter((issue) => issue.kind === 'verified-specification-conflict')
    .flatMap((issue) => issue.chunkIds),
);

/**
 * True when a chunk must not be retrieved: it is on the reviewed list, or the audit or ingest flagged it
 * (`metadata.quarantined`, Plan 35 WP-27) and nobody cleared the flag (`metadata.quarantineCleared`).
 */
export function isQuarantined(chunk: {
  readonly chunkId: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}): boolean {
  if (quarantinedChunkIds.has(chunk.chunkId)) return true;
  return chunk.metadata?.quarantined === true && chunk.metadata?.quarantineCleared !== true;
}
