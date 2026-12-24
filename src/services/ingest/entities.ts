/**
 * Decode the XML/HTML character references that feeds and caption files carry.
 *
 * Contents: `decodeEntities`.
 *
 * Notes: one pass, so "&amp;lt;" stays "&lt;". Unknown names are left as written.
 *
 * Used by: `feeds.ts`, `adapters/youtube-channel.ts`, `adapters/youtube-external-transcripts.ts`.
 */
const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (!body.startsWith('#')) return NAMED[body.toLowerCase()] ?? match;
    const hex = body[1] === 'x' || body[1] === 'X';
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}
