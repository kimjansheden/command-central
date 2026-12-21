export type RenameRule =
  | { kind: 'add-prefix' | 'add-suffix'; value: string }
  | {
      kind: 'replace-prefix' | 'replace-suffix' | 'replace-text';
      find: string;
      value: string;
    }
  | { kind: 'remove-prefix' | 'remove-suffix'; find: string }
  | { kind: 'work-item'; id: number };

/** Transforms literal text. Work-item identifiers are recognized only at the start and require a delimiter. */
export function renamedTitle(title: string, rule: RenameRule): string {
  switch (rule.kind) {
    case 'add-prefix':
      return title.startsWith(rule.value) ? title : rule.value + title;
    case 'add-suffix':
      return title.endsWith(rule.value) ? title : title + rule.value;
    case 'replace-prefix':
      return title.startsWith(rule.find)
        ? rule.value + title.slice(rule.find.length)
        : title;
    case 'replace-suffix':
      return title.endsWith(rule.find)
        ? title.slice(0, -rule.find.length) + rule.value
        : title;
    case 'remove-prefix':
      return title.startsWith(rule.find)
        ? title.slice(rule.find.length)
        : title;
    case 'remove-suffix':
      return title.endsWith(rule.find)
        ? title.slice(0, -rule.find.length)
        : title;
    case 'replace-text':
      return title.split(rule.find).join(rule.value);
    case 'work-item':
      return `#${rule.id} – ${title.replace(/^(?:\s*#\s*\d+(?:\s*[–—:-]\s*|\s+|$))+/u, '').trim()}`;
  }
}

/** Names stay single-line metadata; invalid output blocks the entire preview before any native writes. */
export function titleProblem(title: string): string | null {
  if (!title.trim()) return 'Namnet får inte vara tomt.';
  if (title.length > 200) return 'Namnet får vara högst 200 tecken.';
  if (
    [...title].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return 'Namnet får inte innehålla kontrolltecken.';
  if (title !== title.trim())
    return 'Namnet får inte börja eller sluta med blanksteg.';
  return null;
}

export type RenameChange = { key: string; before: string; after: string };
export type RenameResult = RenameChange & {
  status: 'renamed' | 'unchanged' | 'conflict' | 'indeterminate';
  detail?: string;
};
export type RenameReceipt = { requestId: string; results: RenameResult[] };
