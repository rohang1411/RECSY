/**
 * Narrow a shared Wikipedia infobox to one model.
 *
 * Purpose: one article often covers a series ("S23, S23+, S23 Ultra" or "Pro, Pro Max"). Reading the whole infobox
 * gave a model its sibling's screen, battery and camera. Lines labelled for another model are removed before any
 * parser or language model sees them.
 *
 * Contents: `scopeInfoboxToModel`.
 *
 * Notes: when a field is labelled per model and no label names this one, the field is dropped (unknown) rather
 * than borrowed. Unlabelled text before the first label applies to every model.
 *
 * Used by: `wikipedia.ts`.
 */
import { normalizeIdentityText } from '../identity';
import { renderWikiValues } from './spec-text';

const IGNORED_TOKENS = new Set(['5g', '4g', 'lte', 'the']);

function tokens(value: string): string[] {
  return normalizeIdentityText(value.replace(/\+/g, ' plus '))
    .split(/\s+/)
    .filter((token) => token && !IGNORED_TOKENS.has(token));
}

/** Words or codes that make "Something:" the name of a model rather than of a spec ("Front:", "Wide:"). */
const MODEL_LABEL =
  /^\d{1,2}[ae]?(?=$|\s|\/|,|&)|\bphone\s+\d|\+|\b(?:pro|max|plus|ultra|fe|air|mini|lite|neo|base|standard|models?|edge|fold|flip)\b|\b[a-z]{1,2}\d{1,3}[a-z]?\b|\b(?:iphone|galaxy|pixel|redmi|nothing|oneplus|xperia|moto)\b/i;

const LABEL = /^\s*(?:'{2,3})?\s*([^:'\n]{1,60}?)\s*(?:'{2,3})?\s*:(?!\/)/;

/** The model label a chunk opens with, if any. "Original (S24 FE):" labels the model in the brackets. */
function modelLabel(chunk: string): string | null {
  const raw = chunk.match(LABEL)?.[1];
  if (!raw) return null;
  const bracketed = raw.match(/^(?:original|current)\s*\(([^)]*)\)/i)?.[1];
  // Nothing writes its model numbers in brackets ("Phone (2a)"); other brackets are remarks.
  const named = raw.replace(/\((\d{1,2}[a-z]?)\)/gi, ' $1 ').replace(/\([^)]*\)/g, ' ');
  const label = (bracketed ?? named).replace(/\s+/g, ' ').trim();
  return MODEL_LABEL.test(label) ? label : null;
}

function namesModel(label: string, model: readonly string[]): boolean {
  return label.split(/,|\/|&|\band\b/i).some((part) => {
    if (/\ball\b/i.test(part)) return true;
    const wanted = tokens(part);
    if (wanted.length === 0 || wanted.length > model.length) return false;
    // "Pro Max" names "iPhone 17 Pro Max"; "Pro" does not.
    return wanted.every((token, i) => token === model[model.length - wanted.length + i]);
  });
}

/** Wikitext templates reduced to plain text, so that the remaining "|" characters separate list items. */
function flatten(value: string): string {
  return renderWikiValues(value)
    .replace(/<ref\b[^>]*\/>/gi, ' ')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
    .replace(
      /\{\{\s*(?:ubl|unbulleted list|plainlist|flatlist|collapsible list|hlist|nowrap)\s*\|/gi,
      '\n',
    )
    .replace(/\{\{[^{}]*\}\}/g, ' ')
    .replace(/\{\{|\}\}/g, ' ');
}

function scopeValue(value: string, model: readonly string[]): string | null {
  const kept: string[] = [];
  let include = true;
  let labelled = false;
  let matched = false;
  for (const chunk of flatten(value).split(/<br\s*\/?>|\n|\||(?:^|\s)\*/i)) {
    if (!chunk.trim()) continue;
    const label = modelLabel(chunk);
    if (label) {
      labelled = true;
      include = namesModel(label, model);
      matched ||= include;
    }
    const only = chunk.match(/\(([^()]*?)\s+only\)/i)?.[1];
    if (include && (!only || namesModel(only, model))) kept.push(chunk.trim());
  }
  if (labelled && !matched) return null;
  return kept.join('<br>');
}

export function scopeInfoboxToModel(infobox: string, model: string): string {
  const wanted = tokens(model);
  const fields: { key: string; value: string[] }[] = [];
  const head: string[] = [];
  for (const line of infobox.replace(/\}\}\s*$/, '').split(/\r?\n/)) {
    const field = line.match(/^\s*\|\s*([a-z0-9_ ]+?)\s*=\s*(.*)$/i);
    if (field) fields.push({ key: field[1]!, value: [field[2]!] });
    else if (fields.length > 0) fields.at(-1)!.value.push(line);
    else head.push(line);
  }
  const scoped = fields.flatMap(({ key, value }) => {
    const text = scopeValue(value.join('\n'), wanted);
    return text ? [`| ${key} = ${text}`] : [];
  });
  return [...head, ...scoped, '}}'].join('\n');
}
