/**
 * Finds the image files a message or tool call names by path on this
 * computer: an attachment list line, a Markdown image or link, a path in code
 * ticks, a `file://` link or a bare path. Only Windows drive paths count,
 * because the server resolves them on this computer's disk.
 */

const EXTENSION = String.raw`(?:png|jpe?g|gif|webp|bmp)`;
const MAX_PATHS = 8;

const CANDIDATES = [
  // A line of a delivered reply's attachment list, `- <path> (320 kB)`; the name may hold spaces.
  new RegExp(
    String.raw`^[-*] ([A-Za-z]:[\\/].+?\.${EXTENSION}) \(\d+(?:,\d)? [kM]B\)\s*$`,
    'gim',
  ),
  // `![alt](path)` and `[text](path)`; the path may hold spaces.
  new RegExp(String.raw`\]\(<?([^)\n>]+?\.${EXTENSION})>?\)`, 'gi'),
  // A path in code ticks; it may hold spaces.
  new RegExp(String.raw`\`([^\`\n]+?\.${EXTENSION})\``, 'gi'),
  // A bare path or `file://` link ends at whitespace or a quote.
  new RegExp(
    String.raw`(?<![\w/\\])((?:file:///)?[A-Za-z]:[\\/][^\s\`"'<>|*?()]+?\.${EXTENSION})(?!\w)`,
    'gi',
  ),
];

const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

function localPath(candidate: string): string | null {
  const withoutScheme = candidate.replace(/^file:\/\/\//i, '');
  let decoded = withoutScheme;
  if (withoutScheme !== candidate) {
    try {
      decoded = decodeURIComponent(withoutScheme);
    } catch {
      return null;
    }
  }
  // A path inside JSON arguments has its backslashes doubled.
  return DRIVE_PATH.test(decoded)
    ? decoded.replaceAll('/', '\\').replace(/\\{2,}/g, '\\')
    : null;
}

/** The distinct local image paths in `source`, in the order they first appear. */
export function imagePaths(source: string): string[] {
  const found = new Map<number, string>();
  for (const pattern of CANDIDATES)
    for (const match of source.matchAll(pattern)) {
      const file = localPath((match[1] ?? '').trim());
      if (file) found.set(match.index, file);
    }
  const distinct = new Map<string, string>();
  for (const [, file] of [...found].sort((a, b) => a[0] - b[0]))
    if (!distinct.has(file.toLowerCase()))
      distinct.set(file.toLowerCase(), file);
  return [...distinct.values()].slice(0, MAX_PATHS);
}
