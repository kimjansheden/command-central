import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { Chat } from '../types';
import { chatProvider } from '../shared/provider';
import type { CentralConfig } from './config';
import { centralSnapshot } from './model';
import { claudeChatFiles, manageNativeChat } from './nativeLifecycle';
import { centralSources, readCentralSources } from './sources';

/**
 * Removes archived Codex and Claude chats from the live provider folders once
 * two independent copies are proven: the Markdown backup holds exactly the
 * current version, and a successful Kopia snapshot of the provider folder
 * started after the chat's last change. Anything not proven is kept and its
 * reason reported. Deletion goes through each provider's own mechanism, so no
 * provider index points at a missing file.
 */

/** The Codex exporter's output format that compresses full exports. */
export const CODEX_EXPORT_FORMAT = 3;
/** A snapshot must start this long after the last change to cover it. */
const KOPIA_MARGIN_MS = 2_000;
/** Recorded and live modification times may differ by rounding only. */
const MTIME_TOLERANCE_NS = 2_000;

export type PurgeOptions = {
  codexBackupDir: string;
  claudeBackupDir: string;
  kopiaReceiptDir: string;
  apply: boolean;
};
export type PurgeRow = {
  key: string;
  title: string;
  files: string[];
  status: 'eligible' | 'kept' | 'deleted' | 'failed';
  reason?: string;
  snapshotId?: string;
};
export type KopiaCoverage = {
  root: string;
  startedAtMs: number;
  snapshotId: string;
};
type LiveFile = { path: string; size: number; mtimeNs: bigint };
type Candidate = {
  chat: Chat;
  files: LiveFile[];
  proof: (file: LiveFile) => Promise<string | undefined>;
  remove: () => Promise<void>;
};
export type PurgeDeps = {
  chats: () => Promise<Chat[]>;
  codexRollout: (id: string) => string | null;
  claudeFiles: (chat: Chat) => Promise<{
    session: string | null;
    transcript: string | null;
  }>;
  deleteCodex: (id: string) => Promise<void>;
  deleteClaude: (chat: Chat) => Promise<void>;
};

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

export async function liveFile(file: string): Promise<LiveFile> {
  const info = await stat(file, { bigint: true });
  return { path: file, size: Number(info.size), mtimeNs: info.mtimeNs };
}

const sameVersion = (file: LiveFile, size: unknown, mtimeNs: unknown) =>
  size === file.size &&
  typeof mtimeNs === 'number' &&
  Math.abs(mtimeNs - Number(file.mtimeNs)) <= MTIME_TOLERANCE_NS;

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root.toLowerCase(), file.toLowerCase());
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

/** Successful Kopia snapshots per source folder, from the backup's receipts. */
export async function kopiaCoverage(dir: string): Promise<KopiaCoverage[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const coverage: KopiaCoverage[] = [];
  for (const name of names.filter((item) => item.endsWith('.json'))) {
    try {
      const receipt = record(await readJson(path.join(dir, name)));
      const startedAtMs = Date.parse(String(receipt['snapshotStartedAt']));
      if (
        receipt['lastAttemptStatus'] === 'succeeded' &&
        typeof receipt['source'] === 'string' &&
        typeof receipt['snapshotId'] === 'string' &&
        Number.isFinite(startedAtMs)
      )
        coverage.push({
          root: receipt['source'],
          startedAtMs,
          snapshotId: receipt['snapshotId'],
        });
    } catch {
      // An unreadable receipt proves nothing.
    }
  }
  return coverage;
}

/** The snapshot that captured this version of the file, if any. */
export function coveringSnapshot(
  coverage: KopiaCoverage[],
  file: LiveFile,
): KopiaCoverage | undefined {
  const changedMs = Number(file.mtimeNs / 1_000_000n);
  return coverage.find(
    (item) =>
      isInside(item.root, file.path) &&
      item.startedAtMs > changedMs + KOPIA_MARGIN_MS,
  );
}

/** The path WSL uses for a Windows path, as the exporters record it. */
export function wslPath(file: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(
    file.replace(/^[\\/]{2}\?[\\/]/, ''),
  );
  return match
    ? `/mnt/${match[1]!.toLowerCase()}/${match[2]!.replaceAll('\\', '/')}`
    : file.replaceAll('\\', '/');
}

/** Why the Codex Markdown backup does not prove this rollout, or undefined when it does. */
export async function codexBackupGap(
  backupDir: string,
  state: unknown,
  id: string,
  rollout: LiveFile,
): Promise<string | undefined> {
  const session = record(record(record(state)['sessions'])[id]);
  const outputs = record(session['outputs']);
  const source = record(session['source']);
  const sourcePath = wslPath(rollout.path);
  const matchPath = (file: string) =>
    process.platform === 'win32' ? file.toLowerCase() : file;
  if (!Object.keys(session).length) return 'not in the Codex backup';
  if (outputs['format'] !== CODEX_EXPORT_FORMAT)
    return 'backup not yet in the current export format';
  if (
    typeof source['path'] !== 'string' ||
    matchPath(source['path']) !== matchPath(sourcePath)
  )
    return 'backup made from another file';
  if (!sameVersion(rollout, source['size'], source['mtime_ns']))
    return 'chat changed after its backup';
  for (const rel of [outputs['human'], outputs['full']])
    if (typeof rel !== 'string' || !(await exists(path.join(backupDir, rel))))
      return 'backup file missing';
  return undefined;
}

/** Why the Claude backups do not prove this transcript, or undefined when they do. */
export async function claudeBackupGap(
  backupDir: string,
  copies: unknown,
  exports: unknown,
  transcriptRoot: string,
  transcript: LiveFile,
): Promise<string | undefined> {
  const rel = path
    .relative(path.dirname(transcriptRoot), transcript.path)
    .replaceAll('\\', '/');
  // Windows paths ignore case; the backup records the name as listed on disk.
  const files = record(record(copies)['source_files']);
  const key = Object.keys(files).find(
    (name) => name.toLowerCase() === rel.toLowerCase(),
  );
  if (!key) return 'transcript not in the backup';
  const fingerprint = record(files[key]);
  if (!sameVersion(transcript, fingerprint['size'], fingerprint['mtime_ns']))
    return 'transcript changed after its backup';
  const copy = path.join(backupDir, 'current', key);
  if (!(await exists(copy)) || (await stat(copy)).size !== transcript.size)
    return 'backup copy missing';
  const session = record(
    record(record(exports)['sessions'])[
      path.basename(transcript.path, '.jsonl')
    ],
  );
  if (
    typeof session['rel'] !== 'string' ||
    !(await exists(path.join(backupDir, session['rel'])))
  )
    return 'Markdown export missing';
  return undefined;
}

async function candidates(
  config: CentralConfig,
  options: PurgeOptions,
  deps: PurgeDeps,
): Promise<(Candidate | PurgeRow)[]> {
  const codexState = await readJson(
    path.join(options.codexBackupDir, '.state.json'),
  ).catch(() => ({}));
  const claudeCopies = await readJson(
    path.join(options.claudeBackupDir, '.state.json'),
  ).catch(() => ({}));
  const claudeExports = await readJson(
    path.join(options.claudeBackupDir, '.md_state.json'),
  ).catch(() => ({}));
  const archived = (await deps.chats()).filter((chat) => chat.archived);
  const rows: (Candidate | PurgeRow)[] = [];
  for (const chat of archived) {
    const kept = (reason: string): PurgeRow => ({
      key: chat.key,
      title: chat.title,
      files: [],
      status: 'kept',
      reason,
    });
    if (chat.status === 'working') {
      rows.push(kept('turn in progress'));
      continue;
    }
    try {
      if (chat.source === 'codex') {
        const rollout = deps.codexRollout(chat.nativeId);
        if (!rollout) {
          rows.push(kept('rollout not found'));
          continue;
        }
        rows.push({
          chat,
          files: [await liveFile(rollout)],
          proof: (file) =>
            codexBackupGap(
              options.codexBackupDir,
              codexState,
              chat.nativeId,
              file,
            ),
          remove: () => deps.deleteCodex(chat.nativeId),
        });
      } else if (chatProvider(chat.source) === 'claude') {
        const { session, transcript } = await deps.claudeFiles(chat);
        if (!transcript) {
          rows.push(kept('transcript not found'));
          continue;
        }
        rows.push({
          chat,
          files: [await liveFile(transcript)],
          proof: (file) =>
            claudeBackupGap(
              options.claudeBackupDir,
              claudeCopies,
              claudeExports,
              config.claudeTranscriptRoot,
              file,
            ),
          remove: async () => {
            // Desktop metadata (title, folder) has no other backup; keep a copy.
            // A session started here keeps its own in the launch record.
            if (session) {
              const kept = path.join(
                options.claudeBackupDir,
                'archive',
                'desktop-sessions',
              );
              await mkdir(kept, { recursive: true });
              await copyFile(session, path.join(kept, path.basename(session)));
            }
            await deps.deleteClaude(chat);
          },
        });
      }
    } catch (error) {
      rows.push(kept((error as Error).message));
    }
  }
  return rows;
}

/** Classifies every archived chat and, with `apply`, deletes the proven ones. */
export async function purgeArchivedChats(
  config: CentralConfig,
  options: PurgeOptions,
  deps: PurgeDeps,
): Promise<PurgeRow[]> {
  const coverage = await kopiaCoverage(options.kopiaReceiptDir);
  const rows: PurgeRow[] = [];
  for (const item of await candidates(config, options, deps)) {
    if (!('chat' in item)) {
      rows.push(item);
      continue;
    }
    const row: PurgeRow = {
      key: item.chat.key,
      title: item.chat.title,
      files: item.files.map((file) => file.path),
      status: 'eligible',
    };
    rows.push(row);
    for (const file of item.files) {
      const gap = await item.proof(file);
      const snapshot = coveringSnapshot(coverage, file);
      if (gap || !snapshot) {
        row.status = 'kept';
        row.reason = gap ?? 'no Kopia snapshot since the last change';
        break;
      }
      row.snapshotId = snapshot.snapshotId;
    }
    if (row.status !== 'eligible' || !options.apply) continue;
    try {
      await item.remove();
      row.status = 'deleted';
    } catch (error) {
      row.status = 'failed';
      row.reason = (error as Error).message;
    }
  }
  return rows;
}

/** Codex's own deletion of a saved session; it updates every Codex index. */
export function codexCliDeleter(
  config: Pick<CentralConfig, 'codexHome'>,
  executable: string,
) {
  const run = promisify(execFile);
  return async (id: string): Promise<void> => {
    await run(executable, ['delete', '--force', id], {
      env: { ...process.env, CODEX_HOME: config.codexHome },
      windowsHide: true,
      timeout: 120_000,
    });
    if (codexRolloutOf(config, id))
      throw new Error('Codex still lists the session');
  };
}

export function codexRolloutOf(
  config: Pick<CentralConfig, 'codexHome'>,
  id: string,
): string | null {
  const db = new DatabaseSync(path.join(config.codexHome, 'state_5.sqlite'), {
    readOnly: true,
  });
  try {
    const row = db
      .prepare('SELECT rollout_path FROM threads WHERE id = ?')
      .get(id);
    return row
      ? String(row['rollout_path']).replace(/^[\\/]{2}\?[\\/]/, '')
      : null;
  } finally {
    db.close();
  }
}

/** Live dependencies: Command Central's sources and the providers' own deletion. */
export function livePurgeDeps(
  config: CentralConfig,
  codexExecutable: () => Promise<string>,
): PurgeDeps {
  return {
    chats: async () =>
      centralSnapshot(
        await readCentralSources(centralSources(config).all, config),
        [],
        Date.now(),
      ).chats,
    codexRollout: (id) => codexRolloutOf(config, id),
    claudeFiles: (chat) => claudeChatFiles(config, chat),
    deleteCodex: async (id) =>
      codexCliDeleter(config, await codexExecutable())(id),
    deleteClaude: async (chat) => {
      const status = await manageNativeChat(config, chat, 'delete');
      if (status !== 'completed') throw new Error(`Claude deletion ${status}`);
    },
  };
}
