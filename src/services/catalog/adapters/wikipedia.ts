/**
 * Wikipedia API adapter for phone spec enrichment.
 *
 * Strategy:
 *   1. Search Wikipedia with model-first query variants.
 *   2. Resolve redirects while fetching article wikitext.
 *   3. Extract the `{{Infobox mobile phone}}` block from the wikitext.
 *   4. Use the LLM to convert the raw infobox into a `PhoneSpec` object.
 */
import { env } from '@/env';
import { PhoneSpecSchema, type PhoneSpec } from '@/features/phones/schema';
import { llm } from '@/services/llm';

import { normalizeIdentityText } from '../identity';
import { scopeInfoboxToModel } from './infobox-variants';
import {
  parseOsName,
  parseRearCameraList,
  parseWifiGeneration,
  renderWikiValues,
} from './spec-text';
import { catalogExactModelKey } from '../candidate-policy';
import {
  dropUnstatedClaims,
  projectPhoneSpec,
  type CatalogSpecProjectionInput,
} from '../spec-project';

const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';

const USER_AGENT =
  'RECSYBot/0.1 (https://github.com/rohang1411/RECSY; catalog spec enrichment) contact: github issues';

export interface WikipediaDiagnostics {
  readonly queriesTried: readonly string[];
  readonly matchedTitle: string | null;
  readonly infobox: 'found' | 'missing' | 'no-article';
  readonly specFieldCount: number;
  readonly failureReason?:
    | 'no-article'
    | 'no-infobox'
    | 'llm-empty'
    | 'llm-budget'
    | 'model-mismatch';
  readonly llmAttempted: boolean;
  readonly extractionMethod: 'none' | 'deterministic' | 'llm';
}

export interface WikipediaFetchResult {
  readonly spec: PhoneSpec | null;
  /** The release date the infobox states for this model, as `YYYY-MM-DD`. */
  readonly releaseDate?: string;
  readonly diagnostics: WikipediaDiagnostics;
}

interface SearchTitleResult {
  readonly title: string | null;
  readonly queriesTried: readonly string[];
}

interface WikitextResult {
  readonly title: string | null;
  readonly wikitext: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function wikiApiFetch(params: Record<string, string>): Promise<Response> {
  const url = new URL(WIKIPEDIA_API);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return fetch(url.toString(), {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
  });
}

export async function searchPhoneTitle(brand: string, model: string): Promise<string | null> {
  return (await searchPhoneTitleWithDiagnostics(brand, model)).title;
}

async function searchPhoneTitleWithDiagnostics(
  brand: string,
  model: string,
): Promise<SearchTitleResult> {
  const queriesTried: string[] = [];
  for (const query of buildSearchVariants(brand, model)) {
    queriesTried.push(query);
    const titles = [...(await fullTextSearch(query)), ...(await openSearch(query))];
    const match = pickBestTitle(titles, brand, model);
    if (match) return { title: match, queriesTried };
    await sleep(250);
  }
  return { title: null, queriesTried };
}

async function fullTextSearch(query: string): Promise<string[]> {
  const res = await wikiApiFetch({
    action: 'query',
    list: 'search',
    srsearch: query,
    srlimit: '5',
    format: 'json',
  });
  if (!res.ok) return [];

  const data = (await res.json()) as { query?: { search?: { title?: string }[] } };
  return (data.query?.search ?? [])
    .map((result) => result.title)
    .filter((title): title is string => Boolean(title));
}

async function openSearch(query: string): Promise<string[]> {
  const res = await wikiApiFetch({
    action: 'opensearch',
    search: query,
    limit: '5',
    format: 'json',
  });
  if (!res.ok) return [];

  const data = (await res.json()) as [string, string[], string[], string[]];
  return data[1] ?? [];
}

export function buildSearchVariants(brand: string, model: string): string[] {
  const cleanBrand = brand.trim();
  const cleanModel = model.trim();
  const strippedModel = stripBrandPrefix(cleanModel, cleanBrand);
  const modelStartsWithBrand = normalizeIdentityText(cleanModel).startsWith(
    `${normalizeIdentityText(cleanBrand)} `,
  );
  const rawVariants = [
    cleanModel,
    strippedModel,
    ...(modelStartsWithBrand ? [] : [`${cleanBrand} ${cleanModel}`.trim()]),
  ];

  // Generate + <-> Plus variant exchanges
  const plusVariants: string[] = [];
  for (const v of rawVariants) {
    if (/\bplus\b/i.test(v)) {
      plusVariants.push(v.replace(/\s*\bplus\b/gi, '+'));
    }
    if (v.includes('+')) {
      plusVariants.push(v.replace(/\s*\+\s*/g, ' Plus'));
    }
  }

  // Also include base family variant (e.g. Galaxy S26 for Galaxy S26 Plus / S26+)
  const baseVariants: string[] = [];
  for (const v of [...rawVariants, ...plusVariants]) {
    const stripped = v.replace(/\s*(?:\+|plus)\b/gi, '').trim();
    if (stripped && stripped !== v) {
      baseVariants.push(stripped);
    }
  }

  return [...rawVariants, ...plusVariants, ...baseVariants].filter(dedupeNonEmpty);
}

export function pickBestTitle(
  titles: readonly string[],
  brand: string,
  model: string,
): string | null {
  const modelTokens = tokenizeTitle(stripBrandPrefix(model, brand));
  const modelNumericTokens = numericTokens(modelTokens);
  const modelWordTokens = modelTokens.filter((token) => !isIgnoredSearchToken(token));
  const titleMustCarryBrandOrPhoneFamily =
    modelStartsWithBrand(model, brand) || isGenericShortModel(modelWordTokens);
  let best: { title: string; score: number } | null = null;

  for (const title of titles) {
    const titleTokens = tokenizeTitle(stripParenthetical(title));
    if (titleMustCarryBrandOrPhoneFamily && !hasBrandOrPhoneFamily(titleTokens, brand)) continue;
    const titleNumericTokens = numericTokens(titleTokens);
    if (hasConflictingGeneration(modelNumericTokens, titleNumericTokens)) continue;

    const hasAllNumeric =
      modelNumericTokens.length === 0 ||
      modelNumericTokens.every((token) => titleNumericTokens.includes(token));
    if (!hasAllNumeric) continue;

    const sharedWordTokens = modelWordTokens.filter((token) => titleTokens.includes(token));
    const hasAllModelWords = modelWordTokens.every((token) => titleTokens.includes(token));

    // Check prefix against both titleTokens and brand-stripped title tokens
    const strippedTitleTokens = tokenizeTitle(stripBrandPrefix(stripParenthetical(title), brand));
    const isPrefix =
      (titleTokens.length > 0 &&
        titleTokens.every((token, index) => token === modelTokens[index])) ||
      (strippedTitleTokens.length > 0 &&
        strippedTitleTokens.every((token, index) => token === modelTokens[index]));

    if (!hasAllModelWords && !isPrefix) continue;

    const score =
      (hasAllNumeric ? modelNumericTokens.length * 2 : 0) +
      sharedWordTokens.length +
      (isPrefix ? 2 : 0) +
      (hasAllModelWords ? 2 : 0);
    if (score < 3) continue;
    if (!best || score > best.score) best = { title, score };
  }

  return best?.title ?? null;
}

export async function fetchWikitext(pageTitle: string): Promise<WikitextResult | null> {
  const res = await wikiApiFetch({
    action: 'parse',
    page: pageTitle,
    prop: 'wikitext',
    redirects: '1',
    format: 'json',
  });
  if (!res.ok) return null;

  const data = (await res.json()) as { parse?: { title?: string; wikitext?: { '*'?: string } } };
  const wikitext = data?.parse?.wikitext?.['*'];
  if (!wikitext) return null;
  return { title: data.parse?.title ?? null, wikitext };
}

export function extractInfobox(wikitext: string): string | null {
  const startPattern = /\{\{[Ii]nfobox\s+(?:mobile\s+phone|smartphone|phone)/i;
  const startMatch = wikitext.match(startPattern);
  if (!startMatch || startMatch.index === undefined) return null;

  let depth = 0;
  let i = startMatch.index;
  const end = wikitext.length;

  while (i < end) {
    if (wikitext[i] === '{' && wikitext[i + 1] === '{') {
      depth++;
      i += 2;
    } else if (wikitext[i] === '}' && wikitext[i + 1] === '}') {
      depth--;
      i += 2;
      if (depth === 0) break;
    } else {
      i++;
    }
  }

  return wikitext.slice(startMatch.index, i);
}

async function parseInfoboxWithLlm(
  infoboxWikitext: string,
  brand: string,
  model: string,
): Promise<PhoneSpec | null> {
  const prompt = `You are extracting phone specifications from a raw Wikipedia infobox in wikitext format.
Convert the infobox data into the required JSON schema for a PhoneSpec object.

Rules:
- Extract only ${brand} ${model}. This article may cover multiple models. Do not copy a sibling model's specs or combine values across variants. Omit fields whose exact variant is unclear.
- Only include fields that are clearly present in the infobox. Do NOT invent or guess values.
- Never set a boolean to false or a wattage to 0 because the infobox is silent. Omit the field instead.
- Return compact JSON only. Do not include explanatory text.
- Camera entries should be extracted from fields like "camera", "rear camera", "main camera", "back camera".
- Battery capacity (mah) should come from the "battery" field.
- RAM (ram_gb) and storage (storage_options_gb) from "memory", "ram", "storage", or "internal storage" fields.
- Display info (size_in, resolution, refresh_rate_hz, panel_type) from "screen", "display" fields.
- Omit optional fields entirely if the infobox does not contain them.
- Omit display.features, highlights, colors, and long marketing phrases. Keep strings short.
- For storage_options_gb, parse all listed storage variants (e.g. "128 GB, 256 GB, 512 GB") into an array of numbers.
- For ram_gb, use the highest listed RAM variant as a single integer.
- For wired charging watts (wired_w), parse from "charging" or "fast charging" fields if wattage is stated.
- Round all numeric dimensions, weights, and screen sizes to at most 2 decimal places (never output repeating decimals).

Raw Wikipedia infobox wikitext:
${infoboxWikitext}`;

  try {
    const { value } = await llm.structured({
      model: env.LLM_CHAT_MODEL,
      schema: PhoneSpecSchema,
      schemaName: 'PhoneSpec',
      schemaDescription: 'Phone specification data extracted from a Wikipedia infobox.',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      maxOutputTokens: 8192,
      usageContext: {
        area: 'Catalog enrichment',
        feature: 'Wikipedia spec extraction',
        source: 'catalog.wikipedia',
        taskClass: 'EXTRACTION',
      },
    });
    return dropUnstatedClaims(value, infoboxWikitext);
  } catch (err) {
    console.error('[wikipedia-catalog] LLM structured extraction failed:', err);
    return null;
  }
}

export async function fetchWikipediaSpecs(
  brand: string,
  model: string,
  options: { readonly allowLlm?: boolean } = {},
): Promise<WikipediaFetchResult> {
  try {
    const search = await searchPhoneTitleWithDiagnostics(brand, model);
    const pageTitle = search.title;
    if (!pageTitle) {
      return {
        spec: null,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          infobox: 'no-article',
          failureReason: 'no-article',
        }),
      };
    }

    await sleep(1000);

    const wikitextResult = await fetchWikitext(pageTitle);
    if (!wikitextResult) {
      return {
        spec: null,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          matchedTitle: pageTitle,
          infobox: 'no-article',
          failureReason: 'no-article',
        }),
      };
    }

    const infobox = extractInfobox(wikitextResult.wikitext);
    if (!infobox) {
      return {
        spec: null,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          matchedTitle: wikitextResult.title ?? pageTitle,
          infobox: 'missing',
          failureReason: 'no-infobox',
        }),
      };
    }

    // Series articles label values per model; keep only this one's.
    const scoped = scopeInfoboxToModel(infobox, stripBrandPrefix(model, brand));
    const deterministicInput = parseInfoboxDeterministically(scoped);
    const sharedArticle =
      catalogExactModelKey(brand, model) !==
      catalogExactModelKey(brand, wikitextResult.title ?? pageTitle);
    const normalizedInfobox = normalizeIdentityText(infobox);
    const variantTokens = normalizeIdentityText(model)
      .split(' ')
      .filter(
        (token) =>
          !normalizeIdentityText(wikitextResult.title ?? pageTitle)
            .split(' ')
            .includes(token),
      );
    if (
      sharedArticle &&
      !variantTokens.every((token) => normalizedInfobox.split(' ').includes(token))
    ) {
      return {
        spec: null,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          matchedTitle: wikitextResult.title ?? pageTitle,
          infobox: 'found',
          failureReason: 'model-mismatch',
        }),
      };
    }
    const releaseDate = infoboxReleaseDate(scoped);
    const deterministicProjection = projectPhoneSpec(deterministicInput);
    if (!sharedArticle && deterministicProjection.ok && deterministicProjection.spec) {
      return {
        spec: deterministicProjection.spec,
        releaseDate,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          matchedTitle: wikitextResult.title ?? pageTitle,
          infobox: 'found',
          specFieldCount: countSpecFields(deterministicProjection.spec),
          extractionMethod: 'deterministic',
        }),
      };
    }

    await sleep(1000);

    if (options.allowLlm === false) {
      return {
        spec: null,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          matchedTitle: wikitextResult.title ?? pageTitle,
          infobox: 'found',
          failureReason: 'llm-budget',
        }),
      };
    }
    const spec = await parseInfoboxWithLlm(scoped, brand, model);
    if (!spec) {
      console.warn(`[wikipedia-catalog] LLM failed to produce a valid spec for "${pageTitle}"`);
      return {
        spec: null,
        diagnostics: diagnostics({
          queriesTried: search.queriesTried,
          matchedTitle: wikitextResult.title ?? pageTitle,
          infobox: 'found',
          failureReason: 'llm-empty',
          llmAttempted: true,
          extractionMethod: 'llm',
        }),
      };
    }

    return {
      spec,
      releaseDate,
      diagnostics: diagnostics({
        queriesTried: search.queriesTried,
        matchedTitle: wikitextResult.title ?? pageTitle,
        infobox: 'found',
        specFieldCount: countSpecFields(spec),
        llmAttempted: true,
        extractionMethod: 'llm',
      }),
    };
  } catch (err) {
    console.error(`[wikipedia-catalog] Failed to fetch specs for ${brand} ${model}:`, err);
    return {
      spec: null,
      diagnostics: diagnostics({
        queriesTried: buildSearchVariants(brand, model),
        infobox: 'no-article',
        failureReason: 'no-article',
      }),
    };
  }
}

export async function checkWikipediaAvailability(): Promise<boolean> {
  try {
    const res = await wikiApiFetch({
      action: 'query',
      meta: 'siteinfo',
      format: 'json',
    });
    return res.ok;
  } catch {
    return false;
  }
}

function diagnostics(input: Partial<WikipediaDiagnostics>): WikipediaDiagnostics {
  return {
    queriesTried: input.queriesTried ?? [],
    matchedTitle: input.matchedTitle ?? null,
    infobox: input.infobox ?? 'no-article',
    specFieldCount: input.specFieldCount ?? 0,
    failureReason: input.failureReason,
    llmAttempted: input.llmAttempted ?? false,
    extractionMethod: input.extractionMethod ?? 'none',
  };
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH = `(${MONTHS.join('|')})`;
const WRITTEN_DATE = new RegExp(
  `(\\d{4})-(\\d{2})-(\\d{2})|${MONTH}\\s+(\\d{1,2}),?\\s+(\\d{4})|(\\d{1,2})\\s+${MONTH},?\\s+(\\d{4})`,
  'gi',
);

/**
 * The first day the infobox says the model was on sale. Different markets have different days; the earliest is the
 * release. Returns nothing when the field gives no full date, or only says when the phone is expected.
 */
export function infoboxReleaseDate(
  scopedInfobox: string,
  now: Date = new Date(),
): string | undefined {
  const fields = parseInfoboxFields(scopedInfobox);
  const value = renderWikiValues(pickField(fields, ['released', 'release_date']) ?? '')
    .replace(/<ref\b[^>]*\/>|<ref\b[^>]*>[\s\S]*?<\/ref>|<!--[\s\S]*?-->/gi, ' ')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1');
  if (/\b(?:expected|tba|tbd|upcoming)\b/i.test(value)) return undefined;

  const dates: string[] = [];
  for (const m of value.matchAll(WRITTEN_DATE)) {
    const year = m[1] ?? m[6] ?? m[9]!;
    const month = m[2] ?? String(MONTHS.indexOf((m[4] ?? m[8]!).toLowerCase()) + 1);
    const day = m[3] ?? m[5] ?? m[7]!;
    const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const time = Date.parse(`${date}T00:00:00Z`);
    if (Number.isFinite(time) && time <= now.getTime()) dates.push(date);
  }
  return dates.sort()[0];
}

export function parseInfoboxDeterministically(infoboxWikitext: string): CatalogSpecProjectionInput {
  const fields = parseInfoboxFields(infoboxWikitext);
  const input: CatalogSpecProjectionInput = {
    display: parseDisplayField(pickField(fields, ['display', 'screen'])),
    chipset: cleanFieldValue(pickField(fields, ['soc', 'chipset', 'cpu'])),
    ramGb: parseBaseRamGb(pickField(fields, ['memory', 'ram'])),
    storageOptionsGb: parseStorageOptionsGb(pickField(fields, ['storage', 'internal_memory'])),
    rearCameras: parseRearCameras(pickField(fields, ['rear_camera', 'camera'])),
    frontCamera: parseFrontCamera(pickField(fields, ['front_camera', 'selfie_camera'])),
    batteryMah: parseBatteryMah(pickField(fields, ['battery'])),
    charging: parseCharging(pickField(fields, ['charging'])),
    weightG: parseWeightG(pickField(fields, ['weight'])),
    os: parseOsName(cleanFieldValue(pickField(fields, ['os', 'operating_system']))),
    connectivity: parseConnectivity(pickField(fields, ['connectivity', 'networks'])),
    ipRating: parseIpRating(pickField(fields, ['water_resist', 'water_resistance'])),
    foldable: /fold/i.test(cleanFieldValue(pickField(fields, ['form', 'type'])) ?? ''),
  };

  return input;
}

function parseInfoboxFields(infoboxWikitext: string): Map<string, string> {
  const fields = new Map<string, string>();
  let currentKey: string | null = null;
  let currentValue: string[] = [];

  for (const rawLine of infoboxWikitext.split(/\r?\n/)) {
    const fieldMatch = rawLine.match(/^\s*\|\s*([^=]+?)\s*=\s*(.*)$/);
    if (fieldMatch) {
      if (currentKey) fields.set(currentKey, currentValue.join('\n'));
      currentKey = normalizeInfoboxKey(fieldMatch[1] ?? '');
      currentValue = [fieldMatch[2] ?? ''];
      continue;
    }
    if (currentKey) currentValue.push(rawLine);
  }
  if (currentKey) fields.set(currentKey, currentValue.join('\n'));
  return fields;
}

function normalizeInfoboxKey(value: string): string {
  return normalizeIdentityText(value).replace(/\s+/g, '_');
}

function pickField(fields: Map<string, string>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = fields.get(key);
    if (value) return value;
  }
  return undefined;
}

function cleanFieldValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = renderWikiValues(value)
    .replace(/<ref\b[^>]*\/>/gi, ' ')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, ' ')
    .replace(/\{\{\s*(?:nowrap|ubl|flatlist|plainlist|unbulleted list|hlist)\s*\|/gi, '')
    .replace(/\{\{[^{}]*\}\}/g, ' ')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
    .replace(/'''?/g, '')
    .replace(/<[^>]+>/g, ' ')
    // "4,288 mAh" is one number; "128, 256" (with a space) is a list.
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || undefined;
}

function parseDisplayField(
  value: string | undefined,
): CatalogSpecProjectionInput['display'] | undefined {
  const cleaned = cleanFieldValue(value);
  if (!cleaned) return undefined;
  const sizes = [
    ...cleaned.matchAll(/\b([2-9](?:\.\d+)?)\s*-?\s*(?:inches\b|inch\b|in\b|")/gi),
  ].map((match) => Number(match[1]));
  // A foldable lists its cover screen too; the phone's size is the larger, inner one.
  const size = /\b(?:cover|outer|inner|fold)/i.test(cleaned) ? Math.max(...sizes) : sizes[0];
  const resolution = cleaned.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
  const refresh = cleaned.match(/(\d{2,3})\s*hz\b/i);
  const panel = cleaned.match(/\b(LTPO\s+OLED|Super Retina XDR OLED|AMOLED|OLED|LCD|IPS)\b/i);
  return {
    size_in: size !== undefined && Number.isFinite(size) ? size : undefined,
    resolution: resolution ? `${resolution[1]}x${resolution[2]}` : undefined,
    refresh_rate_hz: refresh ? Number(refresh[1]) : undefined,
    panel_type: panel?.[1],
  };
}

/** The RAM of the entry configuration, which is what every buyer of the model gets. */
function parseBaseRamGb(value: string | undefined): number | undefined {
  // A storage size named in the same field ("16 GB for 1 TB") is not RAM.
  const values = parseGbValues(value).filter((gb) => gb <= 32);
  return values.length > 0 ? Math.min(...values) : undefined;
}

function parseStorageOptionsGb(value: string | undefined): number[] | undefined {
  const values = [...new Set(parseGbValues(value))].sort((a, b) => a - b);
  return values.length > 0 ? values : undefined;
}

/** Sizes memory and storage come in, so that a model number in a list is not read as gigabytes. */
const MEMORY_SIZES = new Set([1, 2, 3, 4, 6, 8, 12, 16, 18, 24, 32, 64, 128, 256, 512, 1024, 2048]);

function parseGbValues(value: string | undefined): number[] {
  const cleaned = cleanFieldValue(value)?.replace(/\([^()]*\)/g, ' ');
  if (!cleaned) return [];
  const values: number[] = [];
  // "128, 256 or 512 GB" shares one unit between its numbers.
  const list =
    /(?<![\d.])((?:\d+(?:\s*(?:,|\/|\bor\b|\band\b|&))+\s*)*\d+(?:\.\d+)?)\s*(TB|GB)\b/gi;
  for (const [, numbers, unit] of cleaned.matchAll(list)) {
    for (const number of numbers!.match(/\d+(?:\.\d+)?/g)!) {
      const gb = Math.round(Number(number) * (unit!.toLowerCase() === 'tb' ? 1024 : 1));
      if (MEMORY_SIZES.has(gb)) values.push(gb);
    }
  }
  return values;
}

function parseRearCameras(value: string | undefined): PhoneSpec['rear_cameras'] | undefined {
  return parseRearCameraList(cleanFieldValue(value));
}

function parseFrontCamera(value: string | undefined): PhoneSpec['front_camera'] | undefined {
  const mp = parseMegapixels(cleanFieldValue(value));
  return mp ? { mp } : undefined;
}

function parseMegapixels(value: string | undefined): number | undefined {
  const match = value?.match(/(\d+(?:\.\d+)?)\s*(?:MP|megapixel)/i);
  if (!match) return undefined;
  const mp = Number(match[1]);
  return Number.isFinite(mp) && mp > 0 ? mp : undefined;
}

function parseBatteryMah(value: string | undefined): number | undefined {
  const cleaned = cleanFieldValue(value);
  const match = cleaned?.match(/(\d{3,5})\s*mAh\b/i);
  if (!match) return undefined;
  const mah = Number(match[1]);
  return Number.isFinite(mah) && mah > 0 ? mah : undefined;
}

function parseCharging(value: string | undefined): PhoneSpec['charging'] {
  const cleaned = cleanFieldValue(value);
  const watts = cleaned?.match(/(\d{1,3})\s*W\b/i);
  return { wired_w: watts ? Number(watts[1]) : undefined };
}

function parseWeightG(value: string | undefined): number | undefined {
  const cleaned = cleanFieldValue(value);
  // Three digits: "4G" and "5G" are networks, not grams.
  const grams = cleaned?.match(/(\d{3}(?:\.\d+)?)\s*g\b/i);
  if (!grams) return undefined;
  const weight = Number(grams[1]);
  return Number.isFinite(weight) && weight > 0 ? weight : undefined;
}

function parseConnectivity(value: string | undefined): PhoneSpec['connectivity'] {
  const cleaned = cleanFieldValue(value);
  return {
    wifi: parseWifiGeneration(cleaned),
    bluetooth: cleaned?.match(/\bBluetooth\s*([\d.]+)/i)?.[1],
    // Silence is not absence: false only when the article says there is none.
    nfc: /\b(?:no|without)\s+nfc\b/i.test(cleaned ?? '')
      ? false
      : /\bNFC\b|near.field/i.test(cleaned ?? '')
        ? true
        : undefined,
    usb: cleaned?.match(/\bUSB(?:-C| Type-C| [\d.]+)?/i)?.[0],
  };
}

function parseIpRating(value: string | undefined): string | undefined {
  return cleanFieldValue(value)
    ?.match(/\bIP\d{2}\b/i)?.[0]
    .toUpperCase();
}

function stripBrandPrefix(model: string, brand: string): string {
  const normalizedBrand = normalizeIdentityText(brand);
  const normalizedModel = normalizeIdentityText(model);
  if (!normalizedBrand || !normalizedModel.startsWith(`${normalizedBrand} `)) return model.trim();
  return model.replace(new RegExp(`^${escapeRegExp(brand)}\\s+`, 'i'), '').trim();
}

function modelStartsWithBrand(model: string, brand: string): boolean {
  const normalizedBrand = normalizeIdentityText(brand);
  return Boolean(normalizedBrand && normalizeIdentityText(model).startsWith(`${normalizedBrand} `));
}

function hasBrandOrPhoneFamily(titleTokens: readonly string[], brand: string): boolean {
  const brandTokens = tokenizeTitle(brand);
  if (brandTokens.some((token) => titleTokens.includes(token))) return true;
  return titleTokens.some((token) => PHONE_FAMILY_TOKENS.has(token));
}

function tokenizeTitle(value: string): string[] {
  return normalizeIdentityText(value)
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean);
}

function numericTokens(tokens: readonly string[]): string[] {
  return tokens.filter((token) => /^\d+$/.test(token));
}

function hasConflictingGeneration(
  modelNumericTokens: readonly string[],
  titleNumericTokens: readonly string[],
): boolean {
  if (modelNumericTokens.length === 0 || titleNumericTokens.length === 0) return false;
  return titleNumericTokens.some((token) => !modelNumericTokens.includes(token));
}

function isIgnoredSearchToken(token: string): boolean {
  return ['phone', 'smartphone', 'mobile'].includes(token);
}

function isGenericShortModel(modelWordTokens: readonly string[]): boolean {
  const meaningful = modelWordTokens.filter(
    (token) => !GENERIC_MODEL_TOKENS.has(token) && !PHONE_FAMILY_TOKENS.has(token),
  );
  return meaningful.length <= 1;
}

const PHONE_FAMILY_TOKENS = new Set([
  'iphone',
  'galaxy',
  'pixel',
  'oneplus',
  'redmi',
  'poco',
  'moto',
  'xperia',
  'nothing',
  'cmf',
]);

const GENERIC_MODEL_TOKENS = new Set([
  'pro',
  'max',
  'plus',
  'ultra',
  'mini',
  'edge',
  'fold',
  'note',
  'air',
  'lite',
  'power',
]);

function stripParenthetical(value: string): string {
  return value.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
}

function dedupeNonEmpty(value: string, index: number, values: readonly string[]): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return values.findIndex((item) => item.trim().toLowerCase() === trimmed.toLowerCase()) === index;
}

function countSpecFields(spec: PhoneSpec): number {
  return Object.values(spec).filter((value) => {
    if (value == null) return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return true;
  }).length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
