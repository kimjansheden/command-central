import { z } from 'zod';

/**
 * Parses only the four keys of `.codex-global-state.json` the app needs. The
 * file holds a lot of unrelated (and private) configuration: zod strips every
 * key not named here, so nothing else can leak through this module.
 */

const BYTE_ORDER_MARK = 0xfeff;

const AssignmentSchema = z.object({ projectId: z.string().nullish() });

const GlobalStateSchema = z.object({
  'thread-project-assignments': z
    .record(z.string(), AssignmentSchema)
    .default({}),
  'app-server-project-id-by-legacy-project-id-by-host': z
    .record(z.string(), z.record(z.string(), z.string()))
    .default({}),
  'projectless-thread-ids': z.array(z.string()).default([]),
  'electron-thread-read-state-v1': z
    .object({
      unreadByIdentity: z
        .record(z.string(), z.record(z.string(), z.array(z.string())))
        .default({}),
    })
    .default({ unreadByIdentity: {} }),
});

export interface CodexGlobalState {
  /** The project the user assigned a thread to, already mapped through the legacy id map. */
  assignedProjectId(threadId: string): string | null;
  isProjectless(threadId: string): boolean;
  /** Codex Desktop's own unread dot (union of every unread list). */
  isUnread(threadId: string): boolean;
}

function formatIssues(error: z.ZodError): string {
  // Paths and codes only: an issue's input value could be private.
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.')}: ${issue.code}`)
    .slice(0, 5)
    .join('; ');
}

/** Case-insensitive host lookup: the env var may differ in case from what Codex stored. */
function findHostMap(
  byHost: Readonly<Record<string, Readonly<Record<string, string>>>>,
  hostKey: string,
): Readonly<Record<string, string>> {
  const wanted = hostKey.toLowerCase();
  for (const [key, map] of Object.entries(byHost)) {
    if (key.toLowerCase() === wanted) return map;
  }
  return {};
}

export function parseCodexGlobalState(
  text: string,
  hostKey: string,
): CodexGlobalState {
  let json: unknown;
  try {
    json = JSON.parse(
      text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text,
    );
  } catch {
    // The native message quotes the file's content; keep it out of errors.
    throw new Error('Codex global state is not valid JSON');
  }
  const parsed = GlobalStateSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Codex global state has an unexpected shape (${formatIssues(parsed.error)})`,
    );
  }
  const state = parsed.data;
  const legacyMap = findHostMap(
    state['app-server-project-id-by-legacy-project-id-by-host'],
    hostKey,
  );
  const assignments = state['thread-project-assignments'];
  const projectless = new Set(state['projectless-thread-ids']);
  const unread = new Set<string>();
  for (const byHost of Object.values(
    state['electron-thread-read-state-v1'].unreadByIdentity,
  )) {
    for (const ids of Object.values(byHost)) {
      for (const id of ids) unread.add(id);
    }
  }

  return {
    assignedProjectId(threadId) {
      const legacyId = Object.hasOwn(assignments, threadId)
        ? assignments[threadId]?.projectId
        : undefined;
      if (legacyId === undefined || legacyId === null) return null;
      return Object.hasOwn(legacyMap, legacyId)
        ? (legacyMap[legacyId] ?? legacyId)
        : legacyId;
    },
    isProjectless: (threadId) => projectless.has(threadId),
    isUnread: (threadId) => unread.has(threadId),
  };
}
