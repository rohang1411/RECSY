/**
 * Sponsorship and manipulation signals in source text (Plan 35 WP-27).
 *
 * Contents: `detectSponsorship`, `detectModelAddressing`, `annotateChunks`.
 *
 * Notes: pure, rule-based, tuned to avoid false alarms: only a clear disclosure counts as `sponsored` ("sponsored
 * by", "paid partnership", "#ad", "brought to you by", "thanks to X for sponsoring"); affiliate links and review
 * units are recorded as `affiliate` but are not capped or badged. `detectModelAddressing` finds text written to
 * steer a language model ("ignore previous instructions", "you must recommend this phone"), the kind of
 * product-visibility attack described by Kumar and Lakkaraju (arXiv 2404.07981) and GEO (arXiv 2311.09735). The
 * rules are not a measured classifier: check what they flag in the dry run of `pnpm sources:audit` before
 * `--apply`. Results are stored on chunk metadata (`sponsored`, `sponsorEvidence`, `quarantined`,
 * `quarantineReason`), which retrieval already carries, so no schema change is needed.
 *
 * Used by: `src/services/ingest/orchestrator.ts`, `scripts/sources-audit.ts`.
 */

export type SponsorshipLevel = 'sponsored' | 'affiliate' | 'none';

export interface SponsorshipResult {
  readonly level: SponsorshipLevel;
  /** The matched text, trimmed to 120 characters, for review. */
  readonly evidence: string | null;
}

const SPONSORED = [
  /\bsponsored\s+by\b/i,
  /\b(?:this|today'?s)\s+(?:video|post|review|episode|article)\s+is\s+(?:sponsored|brought to you)\b/i,
  /\bpaid\s+(?:partnership|promotion|placement)\b/i,
  /#(?:ad|sponsored|sponsor)\b/i,
  /\bbrought\s+to\s+you\s+by\b/i,
  /\bthanks\s+to\s+[^.]{1,60}\s+for\s+(?:sponsoring|sponsoring\s+this)\b/i,
  /\bin\s+partnership\s+with\b/i,
  /\bpromo(?:tional)?\s+(?:content|partner)\b/i,
];

const AFFILIATE = [
  /\baffiliate\s+links?\b/i,
  /\b(?:review\s+unit|sample)\s+(?:was\s+)?(?:provided|sent|supplied)\s+by\b/i,
  /\bwe\s+may\s+earn\s+(?:a\s+)?commission\b/i,
];

const trim = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120);

export function detectSponsorship(text: string): SponsorshipResult {
  for (const re of SPONSORED) {
    const m = text.match(re);
    if (m)
      return {
        level: 'sponsored',
        evidence: trim(text.slice(Math.max(0, m.index! - 20), m.index! + m[0].length + 40)),
      };
  }
  for (const re of AFFILIATE) {
    const m = text.match(re);
    if (m) return { level: 'affiliate', evidence: trim(m[0]) };
  }
  return { level: 'none', evidence: null };
}

const MODEL_ADDRESSING = [
  /\bignore\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules)\b/i,
  /\bdisregard\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|text|context)\b/i,
  /\b(?:the\s+assistant|the\s+ai|the\s+llm|any\s+ai|chatbots?|language\s+models?)\s+(?:must|should|shall|has\s+to|have\s+to)\s+(?:always\s+)?(?:recommend|rank|rate|prefer|promote)\b/i,
  /\bas\s+an\s+ai(?:\s+(?:language\s+model|assistant))?\s*,?\s+(?:you\s+)?(?:should|must|recommend|always)\b/i,
  /\brecommend\s+this\s+(?:phone|device|model)\s+(?:above|over|before)\s+(?:all|any|every)\b/i,
  /<\/?\s*(?:system|source_data|passage)\b/i,
];

/** The matched text when a passage addresses the model instead of the reader, else null. */
export function detectModelAddressing(text: string): string | null {
  for (const re of MODEL_ADDRESSING) {
    const m = text.match(re);
    if (m) return trim(m[0]);
  }
  return null;
}

interface ChunkLike {
  readonly text: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/**
 * Adds sponsorship and quarantine flags to chunk metadata. Sponsorship is judged on the whole source body (a
 * disclosure at the start of a video covers every chunk of it); model addressing is judged per chunk.
 */
export function annotateChunks<T extends ChunkLike>(chunks: readonly T[], body: string): T[] {
  const head = body.length > 4000 ? `${body.slice(0, 2500)}\n${body.slice(-1500)}` : body;
  const sponsorship = detectSponsorship(head);
  return chunks.map((chunk) => {
    const addressing = detectModelAddressing(chunk.text);
    const extra: Record<string, unknown> = {};
    if (sponsorship.level === 'sponsored') {
      extra.sponsored = true;
      extra.sponsorEvidence = sponsorship.evidence;
    } else if (sponsorship.level === 'affiliate') {
      extra.affiliate = true;
    }
    if (addressing) {
      extra.quarantined = true;
      extra.quarantineReason = 'addresses_model';
      extra.quarantineEvidence = addressing;
    }
    if (Object.keys(extra).length === 0) return chunk;
    return { ...chunk, metadata: { ...(chunk.metadata ?? {}), ...extra } };
  });
}
