/**
 * Compares the routing pools with the models each provider says it serves.
 *
 * Contents: `ModelListing` and `findUnservedModels`.
 *
 * Notes: pure. A provider whose list could not be read is reported as not checked, never as healthy.
 *
 * Used by: `scripts/llm-check-models.ts`.
 */
export interface ModelListing {
  readonly providerId: string;
  /** Model ids the provider serves; null when the list could not be read. */
  readonly ids: readonly string[] | null;
}

export function findUnservedModels(
  candidates: readonly { providerId: string; model: string }[],
  listings: readonly ModelListing[],
): { unserved: string[]; notChecked: string[] } {
  const served = new Map(listings.flatMap((l) => (l.ids ? [[l.providerId, new Set(l.ids)]] : [])));
  const unserved = new Set<string>();
  const notChecked = new Set<string>();
  for (const { providerId, model } of candidates) {
    const ids = served.get(providerId);
    if (!ids) notChecked.add(providerId);
    else if (!ids.has(model)) unserved.add(`${providerId}:${model}`);
  }
  return { unserved: [...unserved].sort(), notChecked: [...notChecked].sort() };
}
