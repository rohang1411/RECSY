/**
 * Shared readers for free-text spec strings (camera lists, Wi-Fi and OS names).
 *
 * Purpose: the adapters each guessed these their own way. Camera roles were assigned by position, so a front camera
 * became a "macro" and a telephoto an "ultrawide"; "Wi-Fi 802.11" became "Wi-Fi 80".
 *
 * Contents: `renderWikiValues`, `parseRearCameraList`, `parseWifiGeneration`, `parseOsName`.
 *
 * Notes: a camera whose role the text does not state is left out, so the list may be incomplete. That is why
 * extractors never set `rear_cameras_complete`.
 *
 * Used by: `mobileapi.ts`, `oem-page.ts`, `wikipedia.ts`.
 */
import type { PhoneSpec } from '@/features/phones/schema';

/**
 * Turns the wikitext templates that carry numbers or dates into plain text ("{{val|5000|u=mAh}}" is "5000 mAh"). Without
 * this the value is lost with the template.
 */
export function renderWikiValues(value: string): string {
  return value
    .replace(
      /\{\{\s*(?:start|release)[ _-]?date(?:[ _]and[ _]age)?\s*\|([^{}]*)\}\}/gi,
      (match, args: string) => {
        const [year, month, day] = args.split('|').filter((part) => /^\s*\d+\s*$/.test(part));
        return year && month && day
          ? `${year.trim()}-${month.trim().padStart(2, '0')}-${day.trim().padStart(2, '0')}`
          : match;
      },
    )
    .replace(/&nbsp;|\{\{\s*nbsp\s*\}\}/gi, ' ')
    .replace(/\{\{\s*f\/\s*\}\}/gi, 'f/')
    .replace(/\{\{\s*val\s*\|\s*([\d.,]+)\s*\|\s*u(?:l)?\s*=\s*([^|{}]+)[^{}]*\}\}/gi, '$1 $2')
    .replace(/\{\{\s*resx\s*\|\s*(\d{3,4})\s*\|\s*(\d{3,4})[^{}]*\}\}/gi, '$1x$2')
    .replace(
      /\{\{\s*(?:convert|cvt)\s*\|\s*([\d.]+)\s*\|\s*([^|{}]+?)\s*(?:\|([^{}]*))?\}\}/gi,
      (_match, amount: string, unit: string, rest: string | undefined) =>
        // "157|mm|in" is how Pixel articles give a screen size; phones are compared in inches.
        unit === 'mm' && /^\s*in\b/.test(rest ?? '') && Number(amount) > 100
          ? `${(Number(amount) / 25.4).toFixed(1)} in`
          : `${amount} ${unit}`,
    );
}

type RearCamera = NonNullable<PhoneSpec['rear_cameras']>[number];

/** Checked in order: "ultra wide" must be tried before "wide". */
const ROLES: readonly (readonly [RegExp, RearCamera['type']])[] = [
  [/periscope/i, 'periscope'],
  [/tele(?:photo)?\b|zoom lens/i, 'telephoto'],
  [/ultra[\s-]*wide/i, 'ultrawide'],
  [/macro/i, 'macro'],
  [/depth/i, 'depth'],
  [/\b(?:main|primary|wide)\b/i, 'main'],
];

/** Separators between cameras. A comma or slash inside "f/1.78" or between a camera's attributes is harmless. */
const CAMERA_SEPARATOR = /\+|;|\||\n|,(?=[^,;|+]*?\d+(?:\.\d+)?\s*(?:MP|megapixel))|\band\b/i;

export function parseRearCameraList(text: string | undefined): PhoneSpec['rear_cameras'] {
  if (!text) return undefined;
  const cameras: RearCamera[] = [];
  let seen = 0;
  for (const segment of text.split(CAMERA_SEPARATOR)) {
    if (/\b(?:front|selfie)\b/i.test(segment)) continue;
    const match = segment.match(/(\d+(?:\.\d+)?)\s*(?:MP|megapixel)/i);
    const mp = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(mp) || mp <= 0) continue;
    const stated = ROLES.find(([pattern]) => pattern.test(segment))?.[1];
    // The first camera listed is the main one when nothing says otherwise. Later ones are not guessed.
    const type = stated ?? (seen === 0 ? 'main' : undefined);
    seen += 1;
    if (!type || (type === 'main' && cameras.some((c) => c.type === 'main'))) continue;
    cameras.push({ type, mp, ...(/\bOIS\b|optical image/i.test(segment) ? { ois: true } : {}) });
    if (cameras.length === 5) break;
  }
  return cameras.length > 0 ? cameras : undefined;
}

export function parseWifiGeneration(text: string | undefined): string | undefined {
  const generation = text?.match(/\bWi-?Fi\s*([4-7]E?)\b/i)?.[1];
  if (generation) return `Wi-Fi ${generation.toUpperCase()}`;
  return text && /802\.11[\w/ .-]*\bbe\b/i.test(text) ? 'Wi-Fi 7' : undefined;
}

const OS_NAME =
  /\b(?:Android|iOS|HarmonyOS|HyperOS)\s*\d+(?:\.\d+)?(?:\s*(?:with\s+|\()\s*(?:One UI|HyperOS|OxygenOS|Nothing OS|ColorOS|Funtouch OS|OriginOS)\s*\d+(?:\.\d+){0,2}\)?)?/i;

/** The first versioned OS name. Upgrade histories and marketing sentences around it are dropped. */
export function parseOsName(text: string | undefined): string | undefined {
  return text?.match(OS_NAME)?.[0].trim();
}
