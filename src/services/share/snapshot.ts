/**
 * What a public share link shows (Plan 35 WP-43).
 *
 * Contents: `ShareSnapshot` and `buildShareSnapshot`.
 *
 * Notes: an allowlist, not a filter. Nothing the user typed is copied: no messages, requirements, must-have or
 * deal-breaker text, session title or identifiers. Only the ranked phones and the review excerpts behind them.
 *
 * Used by: `src/services/share/shares.ts`, `src/app/s/[token]/page.tsx`.
 */
import { z } from 'zod';

const MAX_QUOTES = 3;
const MAX_QUOTE_CHARS = 300;

const quote = z.object({ excerpt: z.string(), sourceTitle: z.string().optional() });

const storedPick = z.object({
  slug: z.string(),
  brand: z.string(),
  model: z.string(),
  score: z.number(),
  summary: z.string().catch(''),
  imageUrl: z.string().nullable().catch(null),
  unconfirmedMustHaves: z.array(z.string()).optional().catch(undefined),
  unverifiedDealBreakers: z.array(z.string()).optional().catch(undefined),
  trace: z
    .object({
      aspectBreakdown: z.array(
        z.object({ aspect: z.string(), supportingQuotes: z.array(quote).catch([]) }),
      ),
    })
    .optional()
    .catch(undefined),
});

export interface SharedPick {
  readonly slug: string;
  readonly brand: string;
  readonly model: string;
  readonly score: number;
  readonly summary: string;
  readonly imageUrl: string | null;
  /** True when some requirement could not be checked. The requirement text itself is not shared. */
  readonly hasUnconfirmed: boolean;
  readonly evidence: readonly { aspect: string; excerpt: string; sourceTitle?: string }[];
}

export interface ShareSnapshot {
  readonly v: 1;
  readonly picks: readonly SharedPick[];
}

function clip(text: string): string {
  return text.length > MAX_QUOTE_CHARS ? `${text.slice(0, MAX_QUOTE_CHARS - 1)}…` : text;
}

/** Null when no stored pick can be read, so an empty page is never published. */
export function buildShareSnapshot(picks: readonly unknown[]): ShareSnapshot | null {
  const shared = picks.flatMap((raw): SharedPick[] => {
    const parsed = storedPick.safeParse(raw);
    if (!parsed.success) return [];
    const p = parsed.data;
    const evidence = (p.trace?.aspectBreakdown ?? [])
      .flatMap((a) =>
        a.supportingQuotes.slice(0, 1).map((q) => ({
          aspect: a.aspect,
          excerpt: clip(q.excerpt),
          ...(q.sourceTitle ? { sourceTitle: q.sourceTitle } : {}),
        })),
      )
      .slice(0, MAX_QUOTES);
    return [
      {
        slug: p.slug,
        brand: p.brand,
        model: p.model,
        score: p.score,
        summary: p.summary,
        imageUrl: p.imageUrl,
        hasUnconfirmed: Boolean(p.unconfirmedMustHaves?.length || p.unverifiedDealBreakers?.length),
        evidence,
      },
    ];
  });
  return shared.length > 0 ? { v: 1, picks: shared } : null;
}
