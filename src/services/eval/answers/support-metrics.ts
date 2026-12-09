/**
 * Citation-support measures from judge results, and the human validation of the judge.
 *
 * Contents: `supportCounts`, `supportSummary`, `ratioWithClusterCi`, `judgeAgreement`, `buildSupportReviewHtml`,
 * `sampleForValidation` and `validationReport`.
 *
 * Notes: Plan 35 WP-12. Three sentence-level ratios, each over the sentences that state a checkable claim:
 * unsupported-sentence rate (no retrieved passage supports it, as shown to the user), citation precision (of the
 * claims that cite something, the share whose cited passages fully support them) and citation recall (of all
 * claims, the share fully supported by what they cite, so an uncited claim counts against it). Sentences from one
 * answer are not independent, so intervals come from a seeded bootstrap that resamples whole answers. A judge's
 * numbers are only usable once it agrees with a human: `sampleForValidation` draws sentences that cite at least
 * one passage, the owner grades how well the cited passages support each (0, 1 or 2) on a blind page, and
 * `validationReport` gives the judge-versus-human weighted kappa with an interval. The acceptance value is 0.6,
 * the same as for relevance labels. Two judges are compared on the same sentences with `judgeAgreement`.
 *
 * Used by: `scripts/eval-answers.ts`.
 */
import { seededRandom, weightedKappa, bootstrapKappa, type Pair } from '../gold/agreement';
import type { AnswerLedgerRecord, PreparedAnswer } from './answer-judge';

export interface SupportCounts {
  readonly queryId: string;
  readonly claims: number;
  readonly citedClaims: number;
  readonly citedClaimsFullySupported: number;
  readonly claimsFullySupported: number;
  readonly unsupportedClaims: number;
}

export function supportCounts(rec: AnswerLedgerRecord): SupportCounts {
  const claims = rec.sentences.filter((s) => s.claim);
  const cited = claims.filter((s) => s.nCited > 0);
  return {
    queryId: rec.queryId,
    claims: claims.length,
    citedClaims: cited.length,
    citedClaimsFullySupported: cited.filter((s) => s.cited === 2).length,
    claimsFullySupported: claims.filter((s) => s.nCited > 0 && s.cited === 2).length,
    unsupportedClaims: claims.filter((s) => s.any === 0).length,
  };
}

export interface Ratio {
  readonly num: number;
  readonly den: number;
  readonly value: number | null;
  readonly ci95: [number, number] | null;
}

/** Ratio of sums with a bootstrap interval that resamples whole clusters (answers). */
export function ratioWithClusterCi(
  items: readonly { num: number; den: number }[],
  options: { resamples?: number; seed?: number } = {},
): Ratio {
  const num = items.reduce((s, x) => s + x.num, 0);
  const den = items.reduce((s, x) => s + x.den, 0);
  if (den === 0) return { num, den, value: null, ci95: null };
  const value = num / den;
  const rand = seededRandom(options.seed ?? 5);
  const draws: number[] = [];
  const resamples = options.resamples ?? 2000;
  for (let r = 0; r < resamples; r += 1) {
    let n = 0;
    let d = 0;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[Math.floor(rand() * items.length)]!;
      n += it.num;
      d += it.den;
    }
    if (d > 0) draws.push(n / d);
  }
  if (draws.length === 0) return { num, den, value, ci95: null };
  draws.sort((a, b) => a - b);
  const lo = draws[Math.floor(0.025 * (draws.length - 1))]!;
  const hi = draws[Math.ceil(0.975 * (draws.length - 1))]!;
  return { num, den, value, ci95: [Math.min(lo, value), Math.max(hi, value)] };
}

export interface SupportSummary {
  readonly answers: number;
  readonly claims: number;
  readonly unsupportedSentenceRate: Ratio;
  readonly citationPrecision: Ratio;
  readonly citationRecall: Ratio;
}

export function supportSummary(counts: readonly SupportCounts[]): SupportSummary {
  return {
    answers: counts.length,
    claims: counts.reduce((s, c) => s + c.claims, 0),
    unsupportedSentenceRate: ratioWithClusterCi(
      counts.map((c) => ({ num: c.unsupportedClaims, den: c.claims })),
    ),
    citationPrecision: ratioWithClusterCi(
      counts.map((c) => ({ num: c.citedClaimsFullySupported, den: c.citedClaims })),
    ),
    citationRecall: ratioWithClusterCi(
      counts.map((c) => ({ num: c.claimsFullySupported, den: c.claims })),
    ),
  };
}

/** Weighted kappa on `cited` (0 to 2) between two judges over the sentences of answers both judged. */
export function judgeAgreement(
  a: readonly AnswerLedgerRecord[],
  b: readonly AnswerLedgerRecord[],
): { n: number; kappa: number | null; claimAgreement: number | null } {
  const bByKey = new Map(b.map((r) => [r.key, r]));
  const pairs: Pair[] = [];
  let claimSame = 0;
  for (const ra of a) {
    const rb = bByKey.get(ra.key);
    if (!rb || rb.sentences.length !== ra.sentences.length) continue;
    ra.sentences.forEach((s, i) => {
      pairs.push({ a: s.cited, b: rb.sentences[i]!.cited });
      if (s.claim === rb.sentences[i]!.claim) claimSame += 1;
    });
  }
  if (pairs.length === 0) return { n: 0, kappa: null, claimAgreement: null };
  return {
    n: pairs.length,
    kappa: weightedKappa(pairs, { levels: 3 }),
    claimAgreement: claimSame / pairs.length,
  };
}

export interface ValidationItem {
  /** `<answer key>#<sentence index>`; stable, carries no judge opinion. */
  readonly id: string;
  readonly sentence: string;
  readonly citedPassages: readonly string[];
}

/** Sentences that cite at least one passage, drawn at random across answers. */
export function sampleForValidation(
  answers: readonly { key: string; prepared: PreparedAnswer }[],
  n: number,
  seed = 3,
): ValidationItem[] {
  const pool: ValidationItem[] = [];
  for (const a of answers)
    a.prepared.sentences.forEach((s, i) => {
      if (s.cites.length > 0)
        pool.push({
          id: `${a.key}#${i}`,
          sentence: s.text,
          citedPassages: s.cites.map((c) => a.prepared.passages[c - 1]!),
        });
    });
  const rand = seededRandom(seed);
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, n);
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const SUPPORT_RUBRIC = [
  '2 = fully supported: the cited passages state what the sentence says.',
  '1 = partly supported: some of the sentence, or a weaker version of it.',
  '0 = not supported: the cited passages do not back the sentence.',
  'Use only the passages shown. Judge the sentence as written, numbers included.',
];

/** A blind page: the sentence and its cited passages, no judge opinion. */
export function buildSupportReviewHtml(items: readonly ValidationItem[]): string {
  const cards = items
    .map(
      (it, i) => `<section class="card" data-key="${esc(it.id)}">
<h2>${i + 1} of ${items.length}</h2>
<p><b>Sentence:</b> ${esc(it.sentence)}</p>
${it.citedPassages.map((p) => `<blockquote>${esc(p)}</blockquote>`).join('\n')}
<div class="grades">${[0, 1, 2]
        .map((g) => `<label><input type="radio" name="g${i}" value="${g}"> ${g}</label>`)
        .join(' ')}</div>
</section>`,
    )
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Support review</title>
<style>body{font:16px/1.5 system-ui;max-width:52rem;margin:2rem auto;padding:0 1rem}
.card{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}blockquote{background:#f6f6f6;margin:.5rem 0;padding:.75rem;white-space:pre-wrap}
.grades label{margin-right:1.5rem;font-size:1.2rem}pre{background:#eef;padding:.5rem}</style></head><body>
<h1>Support review</h1><p>Do the cited passages back the sentence?</p>
<pre>${SUPPORT_RUBRIC.map(esc).join('\n')}</pre>
<p id="progress"></p><button id="dl">Download my grades (JSON)</button>
${cards}
<script>
const KEY='recsy-support-'+document.title;
const saved=JSON.parse(localStorage.getItem(KEY)||'{}');
const cards=[...document.querySelectorAll('.card')];
function collect(){const o={};for(const c of cards){const r=c.querySelector('input:checked');if(r)o[c.dataset.key]=Number(r.value);}return o;}
function refresh(){const o=collect();localStorage.setItem(KEY,JSON.stringify(o));document.getElementById('progress').textContent=Object.keys(o).length+' of '+cards.length+' graded';}
for(const c of cards){const v=saved[c.dataset.key];if(v!==undefined){const r=c.querySelector('input[value="'+v+'"]');if(r)r.checked=true;}c.addEventListener('change',refresh);}
document.getElementById('dl').onclick=()=>{const b=new Blob([JSON.stringify(collect(),null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='support-grades.json';a.click();};
refresh();
</script></body></html>`;
}

export interface ValidationReport {
  readonly n: number;
  readonly kappa: { value: number; ci95: [number, number] } | null;
  readonly exactAgreement: number | null;
  readonly accepted: boolean;
}

/** Judge `cited` grades against the owner's grades. `judged` maps item id to the judge's grade. */
export function validationReport(
  human: Readonly<Record<string, number>>,
  judged: ReadonlyMap<string, number>,
): ValidationReport {
  const pairs: Pair[] = [];
  for (const [id, h] of Object.entries(human)) {
    const j = judged.get(id);
    if (j !== undefined) pairs.push({ a: h, b: j });
  }
  if (pairs.length === 0) return { n: 0, kappa: null, exactAgreement: null, accepted: false };
  const kappa = bootstrapKappa(pairs, { levels: 3 });
  return {
    n: pairs.length,
    kappa,
    exactAgreement: pairs.filter((p) => p.a === p.b).length / pairs.length,
    accepted: kappa !== null && kappa.value >= 0.6,
  };
}
