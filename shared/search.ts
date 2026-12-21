import type { Chat } from '../types';

/** Literal, case-insensitive substring terms shared by metadata and transcript search. */
export function searchTerms(query: string): string[] {
  return [
    ...new Set(normalizeSearch(query).trim().split(/\s+/u).filter(Boolean)),
  ];
}

/** NFKC makes equivalent Unicode forms searchable without removing meaningful accents. */
export function normalizeSearch(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('sv-SE');
}

/** Metadata and indexed content are alternative matches for the same literal query. */
export function matchesSearch(
  terms: string[],
  metadata: string,
  snippet: string | undefined,
): boolean {
  return (
    snippet !== undefined ||
    terms.every((term) => normalizeSearch(metadata).includes(term))
  );
}

/** Title hits precede other metadata hits, which precede optional message-only hits. */
export function metadataSearchRank(
  chat: Pick<Chat, 'title' | 'project' | 'nativeId'>,
  terms: string[],
): number {
  if (matchesSearch(terms, chat.title, undefined)) return 0;
  return matchesSearch(
    terms,
    `${chat.title} ${chat.project} ${chat.nativeId}`,
    undefined,
  )
    ? 1
    : 2;
}
