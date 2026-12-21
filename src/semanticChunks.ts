/** Bumping this re-embeds every chat, because chunk hashes and chat signatures include it. */
export const CHUNK_VERSION = 1;
const CHUNK_CHARS = 1200;
const OVERLAP_CHARS = 200;

/** Splits one long message into overlapping windows, preferring whitespace boundaries. */
function windows(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_CHARS);
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end);
      if (space > start + CHUNK_CHARS / 2) end = space;
    }
    parts.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(start + 1, end - OVERLAP_CHARS);
  }
  return parts.filter(Boolean);
}

/**
 * Packs chronological messages into chunks of at most about 1,200 characters.
 * Short messages share a chunk; long ones are windowed with overlap. Packing is
 * greedy from the oldest message, so appending messages to a conversation only
 * changes its last chunks and earlier chunk vectors can be reused by hash.
 */
export function chunkMessages(messages: string[]): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const message of messages.map((text) => text.trim()).filter(Boolean)) {
    if (message.length > CHUNK_CHARS) {
      if (current) chunks.push(current);
      current = '';
      chunks.push(...windows(message));
      continue;
    }
    if (current && current.length + 2 + message.length > CHUNK_CHARS) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n\n${message}` : message;
  }
  if (current) chunks.push(current);
  return chunks;
}
