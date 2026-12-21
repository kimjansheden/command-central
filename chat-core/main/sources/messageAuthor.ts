/** Native delivery envelopes and generated context cannot create human orders. */
export function messageAuthor(
  record: Record<string, unknown>,
  text: string,
  role = 'user',
): 'human' | 'agent' | 'unknown' {
  if (['assistant', 'agentMessage'].includes(role)) return 'agent';
  if (/^\s*(?:\[Command Central order reminder|\[bridge message)/u.test(text))
    return 'agent';
  if (
    /^\s*(?:<codex_delegation>|<subagent_notification>|\[bridge message[^\n]*From: (?!Commander-in-Chief))/u.test(
      text,
    )
  )
    return 'agent';
  if (
    /^\s*(?:<(?:system-reminder|environment_context|task-notification)|# AGENTS\.md|This session is being continued|Another language model started)/u.test(
      text,
    )
  )
    return 'unknown';
  return nativeAuthor(record);
}

/** Native origin and routing metadata outrank the ordinary user-role fallback. */
function nativeAuthor(
  record: Record<string, unknown>,
): 'human' | 'agent' | 'unknown' {
  const metadata = record['internal_chat_message_metadata_passthrough'];
  const encoded =
    typeof metadata === 'string' ? metadata : JSON.stringify(metadata ?? {});
  if (/codex_delegation|agent_to_agent|subagent_notification/u.test(encoded))
    return 'agent';
  if (record['isMeta'] === true || record['isSidechain'] === true)
    return 'unknown';
  const origin = record['origin'];
  if (origin && typeof origin === 'object' && 'kind' in origin) {
    const kind = origin.kind;
    if (kind === 'human') return 'human';
    return kind === 'agent' ? 'agent' : 'unknown';
  }
  // Codex records who wrote each content item: `user` for what the person typed or attached,
  // other types (harness, agents_md, skills) for context the app inserted.
  const provenance = contentProvenance(metadata);
  if (provenance.length)
    return provenance.every((type) => type === 'user') ? 'human' : 'unknown';
  return metadata === undefined ? 'human' : 'unknown';
}

/** The provenance type of each content item in Codex message metadata; empty when it records none. */
function contentProvenance(metadata: unknown): string[] {
  let value = metadata;
  if (typeof value === 'string')
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  const items =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)['content_item_metadata']
      : undefined;
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const provenance =
      item && typeof item === 'object'
        ? (item as Record<string, unknown>)['provenance']
        : undefined;
    const type =
      provenance && typeof provenance === 'object'
        ? (provenance as Record<string, unknown>)['type']
        : undefined;
    return typeof type === 'string' ? type : '';
  });
}
