/** Names retain their visible spelling; identity ignores Unicode variants, repeated spaces and case. */
export function tagName(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

/** The catalog and boolean filter use the same canonical tag identity. */
export function tagId(value: string): string {
  return tagName(value).toLocaleLowerCase('sv');
}
