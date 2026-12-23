import type { Snapshot, View } from '../types';

export const initialView: View = {
  snapshot: null,
  selected: [],
  groupId: '',
  project: '',
  groupName: '',
  message: '',
  notice: '',
  busy: false,
  page: 0,
  open: false,
};

/** Keeps a failed source's last good rows and timestamp in both browser and Claude clients. */
export function mergeSnapshot(
  previous: Snapshot | null,
  incoming: Snapshot,
): Snapshot {
  const failed = new Set(
    incoming.sources
      .filter((source) => !source.ok)
      .map((source) => source.source),
  );
  const current = new Set(incoming.chats.map((chat) => chat.key));
  return {
    ...incoming,
    // Codex's saved projects are read with its chats, so they are kept with them.
    projects: (failed.has('codex') && previous?.projects) || incoming.projects,
    chats: [
      ...incoming.chats,
      ...(previous?.chats ?? []).filter(
        (chat) => failed.has(chat.source) && !current.has(chat.key),
      ),
    ],
    sources: incoming.sources.map((source) =>
      source.ok
        ? source
        : {
            ...source,
            readAtMs:
              previous?.sources.find((old) => old.source === source.source)
                ?.readAtMs ?? null,
          },
    ),
  };
}

/** Rejects an incomplete server envelope before either client replaces its last known snapshot. */
export function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.readAtMs === 'number' &&
    Array.isArray(record.chats) &&
    Array.isArray(record.groups) &&
    Array.isArray(record.sources) &&
    Array.isArray(record.receipts)
  );
}
