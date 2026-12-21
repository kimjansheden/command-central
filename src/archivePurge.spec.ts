import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Chat } from '../types';
import {
  CODEX_EXPORT_FORMAT,
  claudeBackupGap,
  codexBackupGap,
  coveringSnapshot,
  kopiaCoverage,
  purgeArchivedChats,
  wslPath,
  type PurgeDeps,
} from './archivePurge';
import type { CentralConfig } from './config';

// All paths, ids and times below are synthetic.
let root: string;
const CHANGED = new Date('2026-01-10T10:00:00Z');
const SNAPSHOT = '2026-01-10T12:00:00Z';

const chat = (id: number, overrides: Partial<Chat> = {}): Chat => ({
  key: `codex:10000000-0000-4000-8000-00000000000${id}`,
  source: 'codex',
  nativeId: `10000000-0000-4000-8000-00000000000${id}`,
  title: `Synthetic ${id}`,
  project: 'Example',
  status: 'idle',
  touchedAtMs: 0,
  href: null,
  archived: true,
  ...overrides,
});

async function liveFile(name: string, text: string) {
  const file = path.join(root, 'live', name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  await utimes(file, CHANGED, CHANGED);
  const info = await stat(file, { bigint: true });
  return { path: file, size: Number(info.size), mtimeNs: info.mtimeNs };
}

async function receipt(source: string, status: string, startedAt: string) {
  const dir = path.join(root, 'receipts');
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, `${encodeURIComponent(source).length}-${status}.json`),
    `\uFEFF${JSON.stringify({
      source,
      lastAttemptStatus: status,
      snapshotId: `snapshot-${status}`,
      snapshotStartedAt: startedAt,
    })}`,
  );
  return dir;
}

async function codexBackup(
  id: string,
  file: { path: string; size: number; mtimeNs: bigint },
) {
  const dir = path.join(root, 'codex-backup');
  await mkdir(path.join(dir, 'archive'), { recursive: true });
  await writeFile(path.join(dir, 'archive', 'a__human.md'), 'human');
  await writeFile(path.join(dir, 'archive', 'a__full.md.gz'), 'full');
  const state = {
    sessions: {
      [id]: {
        source: {
          path: wslPath(file.path),
          size: file.size,
          mtime_ns: Number(file.mtimeNs),
        },
        outputs: {
          human: 'archive/a__human.md',
          full: 'archive/a__full.md.gz',
          format: CODEX_EXPORT_FORMAT,
        },
      },
    },
  };
  await writeFile(path.join(dir, '.state.json'), JSON.stringify(state));
  return { dir, state };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'central-purge-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('counts a file as captured only by a later successful snapshot of its folder', async () => {
  const file = await liveFile('chat.jsonl', 'x');
  const live = path.join(root, 'live');
  await receipt(live, 'succeeded', SNAPSHOT);
  const dir = await receipt(path.join(root, 'other'), 'succeeded', SNAPSHOT);
  const coverage = await kopiaCoverage(dir);

  expect(coveringSnapshot(coverage, file)?.snapshotId).toBe(
    'snapshot-succeeded',
  );
  expect(
    coveringSnapshot(coverage, {
      ...file,
      mtimeNs: BigInt(Date.parse(SNAPSHOT)) * 1_000_000n,
    }),
  ).toBeUndefined();

  await rm(dir, { recursive: true });
  await receipt(live, 'failed', SNAPSHOT);
  expect(coveringSnapshot(await kopiaCoverage(dir), file)).toBeUndefined();
});

it('proves a Codex rollout only by an export of exactly its current version', async () => {
  const id = chat(1).nativeId;
  const file = await liveFile('rollout.jsonl', 'one');
  const { dir, state } = await codexBackup(id, file);

  expect(await codexBackupGap(dir, state, id, file)).toBeUndefined();
  expect(await codexBackupGap(dir, state, id, { ...file, size: 99 })).toBe(
    'chat changed after its backup',
  );
  state.sessions[id]!.outputs.format = 2;
  expect(await codexBackupGap(dir, state, id, file)).toBe(
    'backup not yet in the current export format',
  );
  expect(await codexBackupGap(dir, state, 'unknown', file)).toBe(
    'not in the Codex backup',
  );
});

it('proves a Claude transcript by its exact copy and its Markdown export', async () => {
  const transcriptRoot = path.join(root, 'live', 'projects');
  const file = await liveFile(
    path.join('projects', 'p', 'session-1.jsonl'),
    'abc',
  );
  const dir = path.join(root, 'claude-backup');
  await mkdir(path.join(dir, 'current', 'projects', 'p'), { recursive: true });
  await writeFile(
    path.join(dir, 'current', 'projects', 'p', 'session-1.jsonl'),
    'abc',
  );
  await writeFile(path.join(dir, 'export.md'), 'md');
  const copies = {
    source_files: {
      'projects/p/session-1.jsonl': {
        size: file.size,
        mtime_ns: Number(file.mtimeNs),
      },
    },
  };
  const exports = { sessions: { 'session-1': { rel: 'export.md' } } };

  expect(
    await claudeBackupGap(dir, copies, exports, transcriptRoot, file),
  ).toBeUndefined();
  // The provider may spell the folder differently from the listed name.
  const upper = { ...file, path: file.path.replace('projects', 'PROJECTS') };
  expect(
    await claudeBackupGap(dir, copies, exports, transcriptRoot, upper),
  ).toBeUndefined();
  expect(
    await claudeBackupGap(dir, copies, { sessions: {} }, transcriptRoot, file),
  ).toBe('Markdown export missing');
});

it('deletes only proven archived chats, and nothing without apply', async () => {
  const proven = chat(1);
  const unproven = chat(2);
  const working = chat(3, { status: 'working' });
  const file = await liveFile('rollout-1.jsonl', 'one');
  const other = await liveFile('rollout-2.jsonl', 'two');
  const { dir } = await codexBackup(proven.nativeId, file);
  const receipts = await receipt(
    path.join(root, 'live'),
    'succeeded',
    SNAPSHOT,
  );
  const deleteCodex = vi.fn(() => Promise.resolve());
  const deps: PurgeDeps = {
    chats: () =>
      Promise.resolve([
        proven,
        unproven,
        working,
        chat(4, { archived: false }),
      ]),
    codexRollout: (id) => (id === proven.nativeId ? file.path : other.path),
    claudeFiles: () => Promise.reject(new Error('unused')),
    deleteCodex,
    deleteClaude: () => Promise.reject(new Error('unused')),
  };
  const options = {
    codexBackupDir: dir,
    claudeBackupDir: path.join(root, 'none'),
    kopiaReceiptDir: receipts,
    apply: false,
  };
  const config = { claudeTranscriptRoot: root } as CentralConfig;

  const preview = await purgeArchivedChats(config, options, deps);
  expect(preview.map((row) => [row.key, row.status])).toEqual([
    [proven.key, 'eligible'],
    [unproven.key, 'kept'],
    [working.key, 'kept'],
  ]);
  expect(deleteCodex).not.toHaveBeenCalled();

  const applied = await purgeArchivedChats(
    config,
    { ...options, apply: true },
    deps,
  );
  expect(applied[0]).toMatchObject({
    status: 'deleted',
    snapshotId: 'snapshot-succeeded',
  });
  expect(deleteCodex).toHaveBeenCalledExactlyOnceWith(proven.nativeId);
});
