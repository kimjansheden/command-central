import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  codexBackupGap,
  codexCliDeleter,
  liveFile,
  type PurgeRow,
} from './archivePurge';

type Home = { codexHome: string; codexBackup: string; kopiaConfig: string };
type Selection = { snapshotId: string; approvedFile?: string; apply: boolean };
type WslRow = PurgeRow & { sha256?: string };
const run = promisify(execFile);
const thread = z.object({
  id: z.uuid(),
  title: z.string(),
  rollout_path: z.string().min(1),
});
type Thread = z.infer<typeof thread>;
const snapshot = z.object({
  id: z.string().regex(/^[a-f0-9]+$/u),
  source: z.object({ path: z.string() }),
  startTime: z.iso.datetime({ offset: true }),
  rootEntry: z.object({ obj: z.string().regex(/^k[a-f0-9]+$/u) }),
  incompleteReason: z.string().optional(),
});

function relativeFile(root: string, file: string): string {
  const relative = path.relative(root, file);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith('../') ||
    path.isAbsolute(relative)
  )
    throw new Error('Rollout is outside the expected directory');
  return relative;
}

/** Read archive state and exclude sessions whose native deletion could remove related records. */
function archivedThreads(home: string, id?: string): Thread[] {
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'), {
    readOnly: true,
  });
  try {
    const sql = `SELECT t.id, t.title, t.rollout_path FROM threads t WHERE t.archived = 1
      AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges e WHERE e.parent_thread_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM thread_attachments a WHERE a.thread_id = t.id)`;
    const rows = id
      ? db.prepare(`${sql} AND t.id = ?`).all(id)
      : db.prepare(sql).all();
    return thread.array().parse(rows);
  } finally {
    db.close();
  }
}

const configSchema = z.object({
  readonly: z.literal(true),
  storage: z.object({
    type: z.literal('filesystem'),
    config: z.object({ path: z.string() }),
  }),
});

/** The three copies must reside on distinct filesystems; a WSL staging repo is not a second backup. */
async function checkFilesystems(home: Home): Promise<void> {
  const config = configSchema.parse(
    JSON.parse(await readFile(home.kopiaConfig, 'utf8')),
  );
  const repo = config.storage.config.path;
  if (!path.isAbsolute(repo))
    throw new Error('Kopia repository path must be absolute');
  const locations = await Promise.all(
    [home.codexHome, home.codexBackup, repo].map((file) => stat(file)),
  );
  if (
    locations.some((location) => !location.isDirectory()) ||
    new Set(locations.map((location) => location.dev)).size !== 3
  )
    throw new Error(
      'Codex, Markdown and Kopia must be on three distinct filesystems',
    );
}

/** Open the selected completed snapshot through the read-only destination connection. */
async function loadSnapshot(home: Home, id: string) {
  const args = [
    `--config-file=${home.kopiaConfig}`,
    '--disable-file-logging',
    '--disable-content-log',
  ];
  const { stdout } = await run(
    'kopia',
    [...args, 'snapshot', 'list', '--all', '--json', '--show-identical'],
    { timeout: 60_000 },
  );
  const match = z
    .array(z.unknown())
    .parse(JSON.parse(stdout))
    .find((value) => {
      return (
        typeof value === 'object' &&
        value !== null &&
        'id' in value &&
        value.id === id
      );
    });
  const selected = snapshot.parse(match);
  if (selected.incompleteReason || !path.isAbsolute(selected.source.path))
    throw new Error(
      'A complete snapshot of an absolute source path is required',
    );
  return {
    ...selected,
    show: async (file: string) => {
      const objectPath = `${selected.rootEntry.obj}/${relativeFile(selected.source.path, file)}`;
      const { stdout: content } = await run(
        'kopia',
        [...args, 'show', objectPath],
        {
          timeout: 120_000,
          maxBuffer: 64 * 1024 * 1024,
          encoding: 'buffer',
        },
      );
      if (!Buffer.isBuffer(content))
        throw new Error('Kopia did not return bytes');
      return createHash('sha256').update(content).digest('hex');
    },
  };
}

async function liveHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    if (!Buffer.isBuffer(chunk))
      throw new Error('Rollout did not return bytes');
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/** Approvals bind the native thread, rollout content and exact Kopia snapshot. */
async function approvedHashes(
  selection: Selection,
): Promise<Map<string, string> | undefined> {
  if (!selection.approvedFile) {
    if (selection.apply) throw new Error('--apply requires --approved');
    return undefined;
  }
  const report = z
    .object({
      mode: z.literal('wsl-codex'),
      apply: z.literal(false),
      rows: z.array(
        z.object({
          key: z.string(),
          status: z.string(),
          snapshotId: z.string().optional(),
          sha256: z.string().optional(),
        }),
      ),
    })
    .parse(JSON.parse(await readFile(selection.approvedFile, 'utf8')));
  return new Map(
    report.rows.flatMap((row) =>
      row.status === 'eligible' &&
      row.snapshotId === selection.snapshotId &&
      row.sha256
        ? [[row.key, row.sha256]]
        : [],
    ),
  );
}

/** Verify an archived rollout against the exact export and the bytes read from the destination snapshot. */
async function proveRollout(
  home: Home,
  item: Thread,
  selected: Awaited<ReturnType<typeof loadSnapshot>>,
  state: unknown,
) {
  const file = await realpath(item.rollout_path);
  relativeFile(path.join(home.codexHome, 'archived_sessions'), file);
  if (file !== item.rollout_path || !file.endsWith('.jsonl'))
    throw new Error('Unexpected archived rollout path');
  const live = await liveFile(file);
  const gap = await codexBackupGap(home.codexBackup, state, item.id, live);
  if (gap) throw new Error(gap);
  if (Date.parse(selected.startTime) <= Number(live.mtimeNs / 1_000_000n))
    throw new Error('Snapshot predates the rollout');
  const sha256 = await liveHash(file);
  if ((await selected.show(file).catch(() => undefined)) !== sha256)
    throw new Error(
      'Exact rollout bytes could not be verified in the destination snapshot',
    );
  return { file, sha256 };
}

/** Enumerate native WSL archive entries and apply only individually approved, still verified files. */
export async function purgeWslCodex(
  home: Home,
  selection: Selection,
  executable: string,
): Promise<WslRow[]> {
  await checkFilesystems(home);
  const approved = await approvedHashes(selection);
  const selected = await loadSnapshot(home, selection.snapshotId);
  const state: unknown = JSON.parse(
    await readFile(path.join(home.codexBackup, '.state.json'), 'utf8'),
  );
  const remove = codexCliDeleter(home, executable);
  const rows: WslRow[] = [];
  for (const item of archivedThreads(home.codexHome)) {
    const key = `wsl-codex:${item.id}`;
    if (approved && !approved.has(key)) continue;
    const row: WslRow = { key, title: item.title, files: [], status: 'kept' };
    rows.push(row);
    try {
      const { file, sha256 } = await proveRollout(home, item, selected, state);
      if (approved && approved.get(key) !== sha256)
        throw new Error('Rollout changed since approval');
      Object.assign(row, {
        files: [file],
        sha256,
        snapshotId: selected.id,
        status: 'eligible',
      });
      if (!selection.apply) continue;
      const fresh = archivedThreads(home.codexHome, item.id)[0];
      if (fresh?.rollout_path !== file || (await liveHash(file)) !== sha256)
        throw new Error('Archive state or rollout changed before deletion');
      await remove(item.id);
      if (
        await stat(file).then(
          () => true,
          (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
        )
      )
        throw new Error('Archived rollout still exists after native deletion');
      row.status = 'deleted';
    } catch (error) {
      if (row.status === 'eligible') row.status = 'failed';
      row.reason = error instanceof Error ? error.message : String(error);
    }
  }
  return rows;
}
