/**
 * Human adjudication of LLM relevance labels: sample selection, blind review page, import and report.
 *
 * Contents: `consensusLabel`, `selectAdjudicationSample`, `buildBlindReviewHtml`, `withLatestGrades`,
 * `parseHumanLabels` and `adjudicationReport`.
 *
 * Notes: Plan 35 WP-10 step 4 and owner decision D4 (the owner adjudicates 20 to 25 percent of LLM labels).
 * The sample mixes two strata. The `random` stratum (at least half the sample, proportional across consensus
 * grades) is an unbiased draw, so the agreement score is computed on it alone. The `disagreement` stratum holds
 * items where the two judges differ; it is where labels are weakest, so those get human labels too, but it
 * would bias kappa and is excluded from the headline. The review page is a single local HTML file: it shows no
 * LLM label, saves progress in the browser and downloads a JSON of grades. Nothing is sent anywhere.
 * Passage and query text are private data: build the page into the private store, never into this repo.
 *
 * Used by: the WP-10 adjudication script (`scripts/eval-gold.ts`).
 */
import {
  bootstrapKappa,
  exactAgreement,
  seededRandom,
  weightedKappa,
  type Pair,
} from './agreement';

export interface JudgedItem {
  /** Stable key, for example `<queryId>:<chunkKey>`. */
  readonly key: string;
  readonly query: string;
  readonly passage: string;
  /** Grade 0 to 3 from each judge, by judge name. */
  readonly llm: Readonly<Record<string, number>>;
}

export type Stratum = 'random' | 'disagreement';

export interface SampledItem extends JudgedItem {
  readonly stratum: Stratum;
}

/** Mean of the judges' grades, rounded down so ties never inflate relevance. */
export function consensusLabel(llm: Readonly<Record<string, number>>): number {
  const v = Object.values(llm);
  if (v.length === 0) throw new Error('No judge labels');
  return Math.floor(v.reduce((s, x) => s + x, 0) / v.length);
}

function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

const spread = (it: JudgedItem) => {
  const v = Object.values(it.llm);
  return Math.max(...v) - Math.min(...v);
};

export interface SampleOptions {
  /** Share of all items to adjudicate; D4 says 0.20 to 0.25. */
  readonly fraction?: number;
  /** Minimum share of the sample drawn at random. */
  readonly randomShare?: number;
  readonly seed?: number;
}

export function selectAdjudicationSample(
  items: readonly JudgedItem[],
  options: SampleOptions = {},
): SampledItem[] {
  const fraction = options.fraction ?? 0.22;
  const randomShare = options.randomShare ?? 0.5;
  if (fraction <= 0 || fraction > 1) throw new Error('fraction must be in (0, 1]');
  if (randomShare < 0.5 || randomShare > 1) throw new Error('randomShare must be in [0.5, 1]');
  const rand = seededRandom(options.seed ?? 1);
  const total = Math.min(items.length, Math.ceil(items.length * fraction));
  const wantRandom = Math.ceil(total * randomShare);

  // Random stratum: proportional across consensus grades, at least one per present grade when room allows.
  const byGrade = new Map<number, JudgedItem[]>();
  for (const it of items) {
    const g = consensusLabel(it.llm);
    byGrade.set(g, [...(byGrade.get(g) ?? []), it]);
  }
  const chosen = new Map<string, SampledItem>();
  const grades = [...byGrade.keys()].sort((a, b) => a - b);
  for (const g of grades) {
    const pool = shuffled(byGrade.get(g)!, rand);
    const quota = Math.max(1, Math.round((pool.length / items.length) * wantRandom));
    for (const it of pool.slice(0, quota)) {
      if (chosen.size < wantRandom) chosen.set(it.key, { ...it, stratum: 'random' });
    }
  }
  // Top up the random stratum if rounding left it short.
  for (const it of shuffled(items, rand)) {
    if (chosen.size >= wantRandom) break;
    if (!chosen.has(it.key)) chosen.set(it.key, { ...it, stratum: 'random' });
  }
  // Disagreement stratum: widest judge gap first, ties broken at random.
  const rest = shuffled(
    items.filter((it) => !chosen.has(it.key) && spread(it) > 0),
    rand,
  ).sort((a, b) => spread(b) - spread(a));
  for (const it of rest) {
    if (chosen.size >= total) break;
    chosen.set(it.key, { ...it, stratum: 'disagreement' });
  }
  // Still short (few disagreements): fill with more random items.
  for (const it of shuffled(items, rand)) {
    if (chosen.size >= total) break;
    if (!chosen.has(it.key)) chosen.set(it.key, { ...it, stratum: 'random' });
  }
  return [...chosen.values()];
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const RUBRIC: readonly string[] = [
  '0 = not relevant: the passage has nothing to do with the question.',
  '1 = related: on the topic but does not answer the question.',
  '2 = partly answers: contains some of the answer, or the answer with caveats.',
  '3 = answers it: directly and clearly answers the question.',
];

/** A self-contained local review page. It shows the question and passage only, never an LLM label. */
export function buildBlindReviewHtml(sample: readonly SampledItem[], seed = 1): string {
  const order = shuffled(sample, seededRandom(seed));
  const cards = order
    .map(
      (it, i) => `<section class="card" data-key="${esc(it.key)}">
<h2>${i + 1} of ${order.length}</h2>
<p class="q"><b>Question:</b> ${esc(it.query)}</p>
<blockquote>${esc(it.passage)}</blockquote>
<div class="grades">${[0, 1, 2, 3]
        .map((g) => `<label><input type="radio" name="g${i}" value="${g}"> ${g}</label>`)
        .join(' ')}</div>
</section>`,
    )
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Relevance review</title>
<style>body{font:16px/1.5 system-ui;max-width:52rem;margin:2rem auto;padding:0 1rem}
.card{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}blockquote{background:#f6f6f6;margin:.5rem 0;padding:.75rem;white-space:pre-wrap}
.grades label{margin-right:1.5rem;font-size:1.2rem}pre{background:#eef;padding:.5rem}</style></head><body>
<h1>Relevance review</h1><p>Grade how well each passage answers its question.</p>
<pre>${RUBRIC.map(esc).join('\n')}</pre>
<p id="progress"></p><button id="dl">Download my grades (JSON)</button>
${cards}
<script>
const KEY='recsy-review-'+document.title;
const saved=JSON.parse(localStorage.getItem(KEY)||'{}');
const cards=[...document.querySelectorAll('.card')];
function collect(){const o={};for(const c of cards){const r=c.querySelector('input:checked');if(r)o[c.dataset.key]=Number(r.value);}return o;}
function refresh(){const o=collect();localStorage.setItem(KEY,JSON.stringify(o));document.getElementById('progress').textContent=Object.keys(o).length+' of '+cards.length+' graded';}
for(const c of cards){const v=saved[c.dataset.key];if(v!==undefined){const r=c.querySelector('input[value="'+v+'"]');if(r)r.checked=true;}c.addEventListener('change',refresh);}
document.getElementById('dl').onclick=()=>{const b=new Blob([JSON.stringify(collect(),null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='human-grades.json';a.click();};
refresh();
</script></body></html>`;
}

/**
 * A sheet can be built before every judge has finished, because the page never shows a judge's grade. This
 * adds the grades that arrived since, so the report compares the owner against every judge that has one.
 */
export function withLatestGrades(
  sample: readonly SampledItem[],
  latest: ReadonlyMap<string, Readonly<Record<string, number>>>,
): SampledItem[] {
  return sample.map((s) => ({ ...s, llm: { ...s.llm, ...latest.get(s.key) } }));
}

export interface HumanLabels {
  readonly labels: Readonly<Record<string, number>>;
  readonly unknownKeys: readonly string[];
  readonly missingKeys: readonly string[];
}

/** Validate the JSON the review page downloads against the sample it was built from. */
export function parseHumanLabels(json: unknown, sample: readonly SampledItem[]): HumanLabels {
  if (typeof json !== 'object' || json === null || Array.isArray(json))
    throw new Error('Expected an object of key to grade');
  const known = new Set(sample.map((s) => s.key));
  const labels: Record<string, number> = {};
  const unknownKeys: string[] = [];
  for (const [k, v] of Object.entries(json)) {
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 3)
      throw new Error(`Grade for ${k} must be a whole number from 0 to 3`);
    if (known.has(k)) labels[k] = v as number;
    else unknownKeys.push(k);
  }
  return { labels, unknownKeys, missingKeys: [...known].filter((k) => !(k in labels)) };
}

export interface AdjudicationReport {
  /** Items in the unbiased random stratum that have a human grade. */
  readonly nRandom: number;
  /** Consensus-versus-human weighted kappa on the random stratum; null when undefined or too few items. */
  readonly kappa: { value: number; ci95: [number, number] } | null;
  readonly exactAgreementRandom: number | null;
  /** Weighted kappa of each judge against the human grades on the random stratum. */
  readonly perJudge: Readonly<Record<string, number | null>>;
  /** Share of all human-graded items where the human grade differs from the consensus by 2 or more. */
  readonly bigMissShare: number | null;
  /** True when kappa is at least the Plan 35 acceptance value of 0.6. */
  readonly accepted: boolean;
}

export const KAPPA_ACCEPT = 0.6;

export function adjudicationReport(
  sample: readonly SampledItem[],
  human: Readonly<Record<string, number>>,
  options: { seed?: number } = {},
): AdjudicationReport {
  const graded = sample.filter((s) => s.key in human);
  const random = graded.filter((s) => s.stratum === 'random');
  const pairs: Pair[] = random.map((s) => ({ a: consensusLabel(s.llm), b: human[s.key]! }));
  const kappa = pairs.length >= 2 ? bootstrapKappa(pairs, { seed: options.seed }) : null;
  const judges = new Set(random.flatMap((s) => Object.keys(s.llm)));
  const perJudge: Record<string, number | null> = {};
  for (const j of judges) {
    const own = random
      .filter((s) => s.llm[j] !== undefined)
      .map((s) => ({ a: s.llm[j]!, b: human[s.key]! }));
    perJudge[j] = own.length >= 2 ? weightedKappa(own) : null;
  }
  const big = graded.filter((s) => Math.abs(consensusLabel(s.llm) - human[s.key]!) >= 2).length;
  return {
    nRandom: random.length,
    kappa,
    exactAgreementRandom: pairs.length > 0 ? exactAgreement(pairs) : null,
    perJudge,
    bigMissShare: graded.length > 0 ? big / graded.length : null,
    accepted: kappa !== null && kappa.value >= KAPPA_ACCEPT,
  };
}
