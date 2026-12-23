/**
 * Pairwise preferences: which of two phones suits a persona better, and how often the ranker agrees with a person.
 *
 * Contents: `choosePairs`, `buildPreferenceHtml`, `preferenceAgreement`, `PreferencePair`.
 *
 * Notes: Plan 35 WP-10 item 7 and WP-13. Each persona gets up to two pairs: the ranker's first pick against its
 * second, and against another phone that also meets the constraints. Sides are shuffled by a hash of the pair, so
 * the ranker's choice is not always on the left, and the page does not say which it is. The pairs file holds the
 * ranker's choice; keep it in the private store.
 *
 * Used by: `scripts/eval-recommender.ts` (`prefs build`, `prefs report`).
 */
import { createHash } from 'node:crypto';

import type { PhoneCatalogEntry } from '@/services/recommender/catalog';

import { wilsonInterval } from '../run-record';

export interface PreferenceOption {
  readonly name: string;
  readonly facts: readonly string[];
}

export interface PreferencePair {
  readonly id: string;
  readonly request: string;
  readonly a: PreferenceOption;
  readonly b: PreferenceOption;
  readonly rankerPrefers: 'a' | 'b';
}

/** Catalog facts only: RECSY's own aspect scores are left out so they cannot steer the person. */
export function preferenceFacts(
  e: Pick<PhoneCatalogEntry, 'msrpUsd' | 'launchDate' | 'spec'>,
): string[] {
  const s = e.spec;
  const facts = [
    e.msrpUsd ? `Price: USD ${Number(e.msrpUsd)}` : 'Price: unknown',
    e.launchDate ? `Launched: ${e.launchDate.getFullYear()}` : null,
  ];
  if (s) {
    const hz = s.display.refresh_rate_hz;
    const watts = s.charging.wired_w;
    facts.push(
      `${s.chipset}, ${s.ram_gb} GB RAM, from ${Math.min(...s.storage_options_gb)} GB`,
      `${s.display.size_in} inch screen${hz ? `, ${hz} Hz` : ''}`,
      `${s.battery_mah} mAh${watts ? `, ${watts} W charging` : ''}`,
      s.rear_cameras
        ? `Rear cameras: ${s.rear_cameras.map((c) => `${c.mp} MP ${c.type}`).join(', ')}`
        : null,
      s.weight_g ? `${s.weight_g} g` : null,
      s.ip_rating ?? null,
      s.update_policy ?? null,
    );
  }
  return facts.filter((f): f is string => f !== null);
}

const hashOf = (s: string) => createHash('sha256').update(s).digest();

/**
 * `ranked` is the persona's picks, best first; `others` are phones that also meet the constraints and were not
 * picked. `prefers` says which of two phones the ranker puts first.
 */
export function choosePairs<T>(
  persona: { readonly id: string; readonly request: string },
  ranked: readonly T[],
  others: readonly T[],
  describe: (phone: T) => PreferenceOption,
  prefers: (x: T, y: T) => T,
): PreferencePair[] {
  const first = ranked[0];
  if (first === undefined) return [];
  const spare =
    others.length > 0 ? others[hashOf(persona.id).readUInt32BE(0) % others.length] : undefined;
  return [ranked[1], spare].flatMap((second, i) => {
    if (second === undefined) return [];
    const id = `${persona.id}-${i}`;
    const winner = prefers(first, second);
    const [x, y] = hashOf(id)[0]! % 2 === 0 ? [first, second] : [second, first];
    return [
      {
        id,
        request: persona.request,
        a: describe(x),
        b: describe(y),
        rankerPrefers: winner === x ? ('a' as const) : ('b' as const),
      },
    ];
  });
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A single page: one question per pair, answers saved in the browser and downloaded as JSON. */
export function buildPreferenceHtml(pairs: readonly PreferencePair[]): string {
  const option = (p: PreferencePair, side: 'a' | 'b') =>
    `<label><input type="radio" name="${p.id}" value="${side}"><b>${escapeHtml(p[side].name)}</b><ul>${p[
      side
    ].facts
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join('')}</ul></label>`;
  return `<!doctype html><meta charset="utf-8"><title>Which phone would you recommend?</title>
<style>body{font:16px system-ui;max-width:760px;margin:2rem auto;padding:0 1rem}fieldset{margin:0 0 1.5rem}
.row{display:flex;gap:1rem}.row label{flex:1;border:1px solid #999;padding:.75rem;cursor:pointer}
button{position:sticky;bottom:1rem;padding:.75rem 1.5rem;font:inherit}</style>
<h1>Which phone would you recommend?</h1>
<p>${pairs.length} questions. Pick the better phone for the request, or "no real difference". Skip any you cannot judge.</p>
${pairs
  .map(
    (p, i) =>
      `<fieldset><legend>${i + 1}. ${escapeHtml(p.request)}</legend><div class="row">${option(p, 'a')}${option(p, 'b')}</div><label><input type="radio" name="${p.id}" value="same">No real difference</label></fieldset>`,
  )
  .join('\n')}
<button id="save">Download my answers</button>
<script>
const key='recsy-preferences';const saved=JSON.parse(localStorage.getItem(key)||'{}');
for(const [n,v] of Object.entries(saved)){const el=document.querySelector('input[name="'+n+'"][value="'+v+'"]');if(el)el.checked=true}
addEventListener('change',e=>{if(e.target.type==='radio'){saved[e.target.name]=e.target.value;localStorage.setItem(key,JSON.stringify(saved))}});
document.getElementById('save').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(saved,null,1)],{type:'application/json'}));a.download='preferences.json';a.click()};
</script>`;
}

/** Share of the person's clear choices (not "same", not skipped) where the ranker put the same phone first. */
export function preferenceAgreement(
  pairs: readonly Pick<PreferencePair, 'id' | 'rankerPrefers'>[],
  answers: Readonly<Record<string, string>>,
) {
  const clear = pairs.filter((p) => answers[p.id] === 'a' || answers[p.id] === 'b');
  const agreed = clear.filter((p) => answers[p.id] === p.rankerPrefers).length;
  return {
    pairs: pairs.length,
    answered: pairs.filter((p) => answers[p.id] !== undefined).length,
    clear: clear.length,
    agreed,
    value: clear.length === 0 ? null : agreed / clear.length,
    ci95: clear.length === 0 ? null : wilsonInterval(agreed, clear.length),
  };
}
