/**
 * Figures on which the retrieved sources disagree, for the "Sources disagree" note under an answer (Plan 35 WP-27).
 *
 * Contents: `findSourceDisagreements`, type `SourceDisagreement`.
 *
 * Notes: pure and deterministic, with no model call. Only kinds of figure that the answer itself states are
 * checked, so the note stays about the question asked. A source counts for a figure only when it states exactly
 * one value for it, and claims about another variant or a comparison are skipped (see `source-conflicts.ts`).
 * RAM, screen size and refresh rate are left out: variants, folding screens and display modes make two
 * different values normal. The false-positive rate is not measured.
 *
 * Used by: `./answer-stream.ts`.
 */
import { stripCitationTags } from '@/lib/unverified';

import { claimsAboutThisPhone, TOLERANCE, type ClaimKey } from '../retrieval/source-conflicts';
import type { RetrievedChunk } from '../retrieval/types';

import { buildCitationUrl } from './citations';

export interface SourceDisagreement {
  /** What the figure is, ready to show, for example "Battery capacity". */
  readonly label: string;
  /** One entry per distinct value, lowest first, each with one source that states it. */
  readonly values: ReadonlyArray<{
    readonly value: string;
    readonly sourceTitle: string;
    readonly sourceUrl: string;
  }>;
}

const SHOWN: Partial<Record<ClaimKey, { label: string; unit: string }>> = {
  battery_mah: { label: 'Battery capacity', unit: 'mAh' },
  wired_w: { label: 'Wired charging power', unit: 'W' },
  wireless_w: { label: 'Wireless charging power', unit: 'W' },
  weight_g: { label: 'Weight', unit: 'g' },
  peak_nits: { label: 'Peak brightness', unit: 'nits' },
};

export function findSourceDisagreements(
  answer: string,
  chunks: readonly RetrievedChunk[],
  model: string,
): SourceDisagreement[] {
  const asked = new Set(
    claimsAboutThisPhone(stripCitationTags(answer), model).map((claim) => claim.key),
  );
  const out: SourceDisagreement[] = [];
  for (const [key, shown] of Object.entries(SHOWN) as Array<
    [ClaimKey, { label: string; unit: string }]
  >) {
    if (!asked.has(key)) continue;

    const bySource = new Map<string, { values: Set<number>; chunk: RetrievedChunk }>();
    for (const chunk of chunks) {
      for (const claim of claimsAboutThisPhone(chunk.text, model)) {
        if (claim.key !== key) continue;
        const entry = bySource.get(chunk.sourceId) ?? { values: new Set<number>(), chunk };
        entry.values.add(claim.value);
        bySource.set(chunk.sourceId, entry);
      }
    }

    const stated = [...bySource.values()]
      .filter((entry) => entry.values.size === 1)
      .map((entry) => ({ value: [...entry.values][0]!, chunk: entry.chunk }))
      .sort((a, b) => a.value - b.value);
    const lowest = stated[0];
    const highest = stated[stated.length - 1];
    if (!lowest || !highest || (highest.value - lowest.value) / lowest.value <= TOLERANCE[key]) {
      continue;
    }

    const distinct = stated.filter((s, i) => stated.findIndex((o) => o.value === s.value) === i);
    out.push({
      label: shown.label,
      values: distinct.map((s) => ({
        value: `${s.value} ${shown.unit}`,
        sourceTitle: s.chunk.source.title ?? s.chunk.source.type,
        sourceUrl: buildCitationUrl(s.chunk),
      })),
    });
  }
  return out;
}
