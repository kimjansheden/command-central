import { z } from 'zod';

/**
 * Parses a Claude Desktop session file. Session files can hold private
 * configuration, so this module reads exactly the fields below: zod strips
 * every other key, and nothing outside this schema is returned or logged.
 */

const nullableString = z.string().nullish();
const nullableMs = z.number().nullish();

const SessionFileSchema = z.object({
  sessionId: z.string().min(1),
  cliSessionId: nullableString,
  cwd: nullableString,
  originCwd: nullableString,
  title: nullableString,
  isArchived: z.boolean().nullish(),
  spawnedFrom: z.object({ sessionId: z.string() }).nullish(),
  createdAt: nullableMs,
  lastActivityAt: nullableMs,
  lastFocusedAt: nullableMs,
  postTurnSummary: z
    .object({
      status_category: nullableString,
      // Shape varies (string, list, flag); only its emptiness is ever used.
      needs_action: z.unknown().optional(),
    })
    .nullish(),
});

export interface ClaudeSessionRecord {
  readonly parentSessionId?: string;
  readonly sessionId: string;
  readonly cliSessionId: string | null;
  readonly cwd: string | null;
  readonly originCwd: string | null;
  readonly title: string;
  readonly isArchived: boolean;
  readonly createdAtMs: number | null;
  readonly lastActivityAtMs: number | null;
  readonly lastFocusedAtMs: number | null;
  readonly statusCategory: string | null;
  readonly hasNeedsAction: boolean;
}

function isNonEmpty(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object' && value !== null) {
    return Object.keys(value).length > 0;
  }
  return value === true;
}

/** Throws a content-free error when the text is not a usable session file. */
export function parseClaudeSessionFile(text: string): ClaudeSessionRecord {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // The native message quotes the file's content; keep it out of errors.
    throw new Error('not valid JSON');
  }
  const parsed = SessionFileSchema.safeParse(json);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((issue) => issue.path.map(String).join('.') || '(root)')
      .join(', ');
    throw new Error(`unexpected shape (fields: ${fields})`);
  }
  const file = parsed.data;
  return {
    ...(file.spawnedFrom
      ? { parentSessionId: file.spawnedFrom.sessionId }
      : {}),
    sessionId: file.sessionId,
    cliSessionId: file.cliSessionId ?? null,
    cwd: file.cwd ?? null,
    originCwd: file.originCwd ?? null,
    title: file.title ?? '',
    isArchived: file.isArchived === true,
    createdAtMs: file.createdAt ?? null,
    lastActivityAtMs: file.lastActivityAt ?? null,
    lastFocusedAtMs: file.lastFocusedAt ?? null,
    statusCategory: file.postTurnSummary?.status_category ?? null,
    hasNeedsAction: isNonEmpty(file.postTurnSummary?.needs_action),
  };
}
