/**
 * Sites whose terms do not allow their text to be used here.
 *
 * Contents: `mayBeCollected`.
 * Notes: everything ingestion stores is later retrieved into model prompts, so a licence that prohibits AI
 * inference rules the site out. https://www.gsmarena.com/license.xml prohibits "ai-inference". The same host is
 * marked disabled in `scripts/seed/domain-profiles.ts`.
 * Used by: `adapters/article.ts`.
 */
const NOT_COLLECTED_HOSTS: readonly string[] = ['gsmarena.com'];

export function mayBeCollected(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return !NOT_COLLECTED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}
