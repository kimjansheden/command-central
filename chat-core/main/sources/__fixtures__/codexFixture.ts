import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Synthetic Codex stores for tests. The database is real SQLite in WAL mode
 * and the writer connection stays open, so the data lives in the `-wal` file
 * exactly as it does while Codex Desktop is running.
 */

export interface FixtureThread {
  readonly id: string;
  readonly title?: string | null;
  readonly firstUserMessage?: string | null;
  readonly cwd?: string | null;
  readonly rolloutPath?: string | null;
  readonly projectId?: string | null;
  readonly archived?: boolean;
  readonly threadSource?: string | null;
  readonly createdAtMs?: number | null;
  readonly updatedAtMs?: number | null;
  readonly recencyAtMs?: number | null;
}

export interface FixtureProject {
  readonly id: string;
  readonly name: string;
  readonly roots: readonly string[];
}

export interface CodexFixtureSpec {
  readonly threads: readonly FixtureThread[];
  readonly projects?: readonly FixtureProject[];
  readonly hostKey: string;
  /** thread id -> legacy project id */
  readonly assignments?: Readonly<Record<string, string>>;
  /** legacy project id -> current project id */
  readonly legacyMap?: Readonly<Record<string, string>>;
  readonly projectless?: readonly string[];
  readonly unread?: readonly string[];
}

export interface CodexFixture {
  readonly dir: string;
  readonly dbPath: string;
  readonly globalStatePath: string;
  /** Closes the writer (which checkpoints and removes the WAL). */
  close(): void;
}

export const PRIVATE_MARKER = 'PRIVATE-FIXTURE-VALUE-DO-NOT-LEAK';

/** Populates a synthetic WAL database in one transaction, retaining the open writer. */
function populateDatabase(db: DatabaseSync, spec: CodexFixtureSpec): void {
  // synchronous=OFF keeps fixture creation fast; the data is still in the -wal file.
  db.exec(
    'PRAGMA synchronous=OFF; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;',
  );
  db.exec('BEGIN');
  db.exec(`
    CREATE TABLE threads (
      id TEXT PRIMARY KEY, title TEXT, cwd TEXT, rollout_path TEXT,
      project_id TEXT, archived INTEGER NOT NULL, thread_source TEXT,
      created_at_ms INTEGER, updated_at_ms INTEGER, recency_at_ms INTEGER,
      first_user_message TEXT
    );
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER);
    CREATE TABLE project_roots (project_id TEXT NOT NULL, position INTEGER, path TEXT NOT NULL);
  `);
  const insertThread = db.prepare(
    'INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const thread of spec.threads) {
    insertThread.run(
      thread.id,
      thread.title ?? null,
      thread.cwd ?? null,
      thread.rolloutPath ?? null,
      thread.projectId ?? null,
      thread.archived === true ? 1 : 0,
      thread.threadSource === undefined ? 'user' : thread.threadSource,
      thread.createdAtMs ?? null,
      thread.updatedAtMs ?? null,
      thread.recencyAtMs ?? null,
      thread.firstUserMessage ?? null,
    );
  }
  const insertProject = db.prepare('INSERT INTO projects VALUES (?, ?, ?)');
  const insertRoot = db.prepare('INSERT INTO project_roots VALUES (?, ?, ?)');
  (spec.projects ?? []).forEach((project, position) => {
    insertProject.run(project.id, project.name, position);
    project.roots.forEach((root, rootPosition) => {
      insertRoot.run(project.id, rootPosition, root);
    });
  });
  db.exec('COMMIT');
}

/** Writes the synthetic assignment and unread maps consumed alongside the fixture database. */
async function writeGlobalState(
  dir: string,
  spec: CodexFixtureSpec,
): Promise<string> {
  const assignments: Record<string, unknown> = {};
  for (const [threadId, projectId] of Object.entries(spec.assignments ?? {})) {
    assignments[threadId] = { projectKind: 'local', projectId };
  }
  const globalStatePath = path.join(dir, '.codex-global-state.json');
  await fsp.writeFile(
    globalStatePath,
    JSON.stringify({
      'thread-project-assignments': assignments,
      'app-server-project-id-by-legacy-project-id-by-host': {
        [spec.hostKey]: spec.legacyMap ?? {},
      },
      'projectless-thread-ids': spec.projectless ?? [],
      'electron-thread-read-state-v1': {
        version: 1,
        unreadByIdentity: { identityA: { 'local:host': spec.unread ?? [] } },
      },
      'unrelated-private-setting': { token: PRIVATE_MARKER },
    }),
  );

  return globalStatePath;
}

export async function createCodexFixture(
  dir: string,
  spec: CodexFixtureSpec,
): Promise<CodexFixture> {
  await fsp.mkdir(dir, { recursive: true });
  const dbPath = path.join(dir, 'state_5.sqlite');
  const db = new DatabaseSync(dbPath);
  populateDatabase(db, spec);

  const globalStatePath = await writeGlobalState(dir, spec);

  let open = true;
  return {
    dir,
    dbPath,
    globalStatePath,
    close: () => {
      if (!open) return; // tests close early and afterEach closes again
      open = false;
      db.close();
    },
  };
}

export interface FixtureTurn {
  readonly threadId: string;
  /** Codex's own status value: inProgress, completed, interrupted or failed. */
  readonly status: string;
  /** When the turn started; an ended turn also completes then. */
  readonly atMs: number;
}

/** Writes a closed history database whose turns are ordered as listed. */
export function writeTurnHistory(
  dir: string,
  turns: readonly FixtureTurn[],
): string {
  const historyPath = path.join(dir, 'thread_history_1.sqlite');
  const db = new DatabaseSync(historyPath);
  try {
    db.exec(`
      CREATE TABLE thread_turns (
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
        rollout_ordinal INTEGER NOT NULL, status TEXT NOT NULL,
        started_at INTEGER, completed_at INTEGER,
        PRIMARY KEY (thread_id, turn_id)
      );
      CREATE UNIQUE INDEX idx_thread_turns_page ON thread_turns(thread_id, rollout_ordinal);
    `);
    const insert = db.prepare(
      'INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?)',
    );
    turns.forEach((turn, ordinal) => {
      const seconds = Math.floor(turn.atMs / 1000);
      insert.run(
        turn.threadId,
        `turn-${ordinal}`,
        ordinal,
        turn.status,
        seconds,
        turn.status === 'inProgress' ? null : seconds,
      );
    });
  } finally {
    db.close();
  }
  return historyPath;
}

/** Inserts invented question/reply items using the same indexed turn ranges as Codex. */
export function writeHistoryItems(
  dir: string,
  items: readonly {
    threadId: string;
    turnOrdinal: number;
    item: Record<string, unknown>;
  }[],
): void {
  const db = new DatabaseSync(path.join(dir, 'thread_history_1.sqlite'));
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS thread_items (
        thread_id TEXT, turn_id TEXT, item_id TEXT, item_type TEXT,
        rollout_ordinal INTEGER, updated_at_ordinal INTEGER, item_json TEXT,
        PRIMARY KEY (thread_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_thread_items_by_turn_page ON thread_items(thread_id, turn_id, rollout_ordinal);
      CREATE INDEX IF NOT EXISTS idx_thread_items_updated_page ON thread_items(thread_id, updated_at_ordinal);
    `);
    const insert = db.prepare(
      'INSERT OR REPLACE INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    items.forEach(({ threadId, turnOrdinal, item }, index) => {
      insert.run(
        threadId,
        `turn-${turnOrdinal}`,
        String(item['id']),
        String(item['type']),
        index + 1,
        index + 1,
        JSON.stringify(item),
      );
    });
  } finally {
    db.close();
  }
}

export function rolloutLines(...types: readonly (string | null)[]): string {
  return types
    .map((type) =>
      JSON.stringify(
        type === null
          ? { type: 'response_item', payload: { type: 'message' } }
          : { type: 'event_msg', payload: { type } },
      ),
    )
    .join('\n')
    .concat('\n');
}
