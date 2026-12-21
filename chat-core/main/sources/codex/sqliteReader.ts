import { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import type { CodexDbReader, CodexDbSnapshot } from '../../../shared/contracts';
/**
 * Reads Codex's state database (`state_5.sqlite`) in place through a
 * read-only connection, and selects only the columns the contract names.
 * SQLite gives a read-only reader a consistent view while Codex writes; the
 * reader changes nothing but SQLite's own read marks in the `-shm` file.
 */

const ThreadRowSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  cwd: z.string().nullable(),
  rollout_path: z.string().nullable(),
  project_id: z.string().nullable(),
  archived: z.number(),
  thread_source: z.string().nullable(),
  created_at_ms: z.number().nullable(),
  updated_at_ms: z.number().nullable(),
  recency_at_ms: z.number().nullable(),
});

const ProjectRowSchema = z.object({ id: z.string(), name: z.string() });
const RootRowSchema = z.object({ project_id: z.string(), path: z.string() });

// Named titles win; only unnamed threads need their first message for the display preview.
const THREAD_COLUMNS_SQL =
  'cwd, rollout_path, project_id, archived, thread_source, ' +
  'created_at_ms, updated_at_ms, recency_at_ms FROM threads';
const PROJECTS_SQL = 'SELECT id, name FROM projects ORDER BY position, id';
const ROOTS_SQL =
  'SELECT project_id, path FROM project_roots ORDER BY project_id, position';

function parseRows<T>(
  schema: z.ZodType<T>,
  rows: unknown[],
  what: string,
): T[] {
  return rows.map((row) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success) {
      // Column names only: the message must never echo row values.
      const columns = parsed.error.issues
        .map((issue) => issue.path.join('.'))
        .join(', ');
      throw new Error(`Unexpected ${what} row shape (columns: ${columns})`);
    }
    return parsed.data;
  });
}

/** Older databases have no edge table; malformed existing tables fail the read. */
function readSpawnEdges(db: DatabaseSync): { parent: string; child: string }[] {
  if (
    !db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='thread_spawn_edges'",
      )
      .get()
  )
    return [];
  const schema = z.object({
    parent_thread_id: z.string(),
    child_thread_id: z.string(),
  });
  return parseRows(
    schema,
    db
      .prepare(
        'SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges',
      )
      .all(),
    'spawn edge',
  ).map((row) => ({
    parent: row.parent_thread_id,
    child: row.child_thread_id,
  }));
}

function readDatabaseSync(
  dbPath: string,
  includePromptTitles: boolean,
  includeRelations: boolean,
): CodexDbSnapshot {
  // Read-only: a missing file is an error rather than a new empty database.
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const threads = parseRows(
      ThreadRowSchema,
      db
        .prepare(
          `SELECT id, ${includePromptTitles ? "CASE WHEN trim(title) <> '' THEN title ELSE first_user_message END AS title" : 'title'}, ${THREAD_COLUMNS_SQL}`,
        )
        .all(),
      'thread',
    );
    const projects = parseRows(
      ProjectRowSchema,
      db.prepare(PROJECTS_SQL).all(),
      'project',
    );
    const roots = parseRows(
      RootRowSchema,
      db.prepare(ROOTS_SQL).all(),
      'project root',
    );
    return {
      ...(includeRelations ? { spawnEdges: readSpawnEdges(db) } : {}),
      threads: threads.map((row) => ({
        id: row.id,
        title: row.title,
        cwd: row.cwd,
        rolloutPath: row.rollout_path,
        projectId: row.project_id,
        archived: row.archived !== 0,
        threadSource: row.thread_source,
        createdAtMs: row.created_at_ms,
        updatedAtMs: row.updated_at_ms,
        recencyAtMs: row.recency_at_ms,
      })),
      projects,
      projectRoots: roots.map((row) => ({
        projectId: row.project_id,
        path: row.path,
      })),
    };
  } finally {
    db.close();
  }
}

/** Metadata-only consumers can disable the initial-prompt fallback for unnamed chats. */
export function createCodexDbReader(
  includePromptTitles = true,
  includeRelations = false,
): CodexDbReader {
  return {
    read: (dbPath) =>
      new Promise<CodexDbSnapshot>((resolve, reject) => {
        try {
          resolve(
            readDatabaseSync(dbPath, includePromptTitles, includeRelations),
          );
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }),
  };
}
