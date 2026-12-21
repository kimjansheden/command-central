import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CentralConfig } from './config';
import type { Chat } from '../types';
import { renameNativeChat } from './nativeRename';
import { deleteNativeFiles, manageNativeChat } from './nativeLifecycle';
import { readGeminiHistory } from './geminiHistory';
import { centralSources, readCentralSources } from './sources';

let config: CentralConfig;
const id = '80000000-0000-4000-8000-000000000001';
const chat: Chat = {
  key: `codex:${id}`,
  nativeId: id,
  source: 'codex',
  title: 'Invented native task',
  project: 'Invented project',
  status: 'idle',
  touchedAtMs: 1000,
  href: null,
};

beforeEach(async () => {
  const dir = await mkdtemp(
    path.join(os.tmpdir(), 'central-native-action-test-'),
  );
  config = {
    dataDir: dir,
    orderRegisterDir: dir,
    codexHome: dir,
    claudeSessionRoots: [dir],
    claudeTranscriptRoot: dir,
    relations: [],
    bridgeRoot: dir,
    codexCallerThreadId: id,
  };
});
afterEach(async () => {
  await rm(config.dataDir, { recursive: true, force: true });
});

it('executes the real Codex child adapter and verifies native names and archive state through read-only metadata', async () => {
  const db = new DatabaseSync(path.join(config.dataDir, 'state_5.sqlite'));
  db.exec(
    'CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, archived INTEGER)',
  );
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, 0)').run(
    id,
    chat.title,
    chat.title,
  );
  db.close();
  await mkdir(path.join(config.dataDir, 'scripts'));
  await writeFile(
    path.join(config.dataDir, 'scripts/codex_app.mjs'),
    `
    import { DatabaseSync } from 'node:sqlite';
    import { writeFile } from 'node:fs/promises';
    import { appendFileSync, existsSync } from 'node:fs';
    export const discoverAppPipe = () => {
      appendFileSync(new URL('../discoveries.txt', import.meta.url), 'discovery\\n');
      return 'invented-test-pipe';
    };
    export async function callAppTool(pipe, tool, args, context) {
      if (existsSync(new URL('../disconnected', import.meta.url))) throw new Error('Disconnected');
      if (pipe !== 'invented-test-pipe' || context.threadId !== ${JSON.stringify(id)}) throw new Error('Wrong caller');
      await writeFile(new URL('../captured.json', import.meta.url), JSON.stringify({ tool, args }));
      const db = new DatabaseSync(new URL('../state_5.sqlite', import.meta.url));
      try {
        if (tool === 'set_thread_title') db.prepare('UPDATE threads SET name = ? WHERE id = ?').run(args.title, args.threadId);
        else if (tool === 'set_thread_archived') db.prepare('UPDATE threads SET archived = ? WHERE id = ?').run(Number(args.archived), args.threadId);
        else if (tool !== 'delete_thread') throw new Error('Unexpected tool');
      } finally { db.close(); }
      return {};
    }
  `,
  );
  await renameNativeChat(config, chat, 'Native name – åäö');
  expect(
    JSON.parse(
      await readFile(path.join(config.dataDir, 'captured.json'), 'utf8'),
    ),
  ).toEqual({
    tool: 'set_thread_title',
    args: { threadId: id, title: 'Native name – åäö' },
  });
  expect(await manageNativeChat(config, chat, 'archive')).toBe('completed');
  expect(await manageNativeChat(config, chat, 'unarchive')).toBe('completed');
  expect(await manageNativeChat(config, chat, 'delete')).toBe(
    'awaiting-confirmation',
  );
  // Rename discovers independently; the three lifecycle requests share one discovery.
  expect(
    (await readFile(path.join(config.dataDir, 'discoveries.txt'), 'utf8'))
      .trim()
      .split('\n'),
  ).toHaveLength(2);
  await writeFile(path.join(config.dataDir, 'disconnected'), 'invented');
  await expect(manageNativeChat(config, chat, 'archive')).rejects.toThrow(
    'not confirmed',
  );
  await rm(path.join(config.dataDir, 'disconnected'));
  expect(await manageNativeChat(config, chat, 'archive')).toBe('completed');
  expect(
    (await readFile(path.join(config.dataDir, 'discoveries.txt'), 'utf8'))
      .trim()
      .split('\n'),
  ).toHaveLength(3);
});

it('validates every deletion target before removing any file', async () => {
  const allowed = path.join(config.dataDir, 'allowed');
  await mkdir(allowed);
  const inside = path.join(allowed, 'inside.json');
  const outside = path.join(config.dataDir, 'outside.json');
  const missing = path.join(config.dataDir, 'absent-optional-home');
  await writeFile(inside, 'invented');
  await writeFile(outside, 'invented');
  await expect(
    deleteNativeFiles([inside, outside], [allowed, missing]),
  ).rejects.toThrow('outside');
  expect((await stat(inside)).isFile()).toBe(true);
  await deleteNativeFiles([inside], [allowed, missing]);
  await expect(stat(inside)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await stat(outside)).isFile()).toBe(true);
});

it('marks Gemini archive unsupported and deletes all enumerated copies of one exact native session', async () => {
  const homes = [
    path.join(config.dataDir, 'first'),
    path.join(config.dataDir, 'second'),
  ];
  config.geminiHomes = homes;
  for (const home of homes) {
    await mkdir(path.join(home, 'tmp/example/chats'), { recursive: true });
    await writeFile(
      path.join(home, 'tmp/example/chats/session-synthetic.json'),
      JSON.stringify({
        sessionId: id,
        startTime: '2026-01-01T10:00:00Z',
        lastUpdated: '2026-01-01T11:00:00Z',
        summary: chat.title,
        messages: [],
      }),
    );
  }
  const gemini = (await readGeminiHistory(config)).chats[0]!;
  expect(await manageNativeChat(config, gemini, 'archive')).toBe('unsupported');
  await renameNativeChat(config, gemini, 'Changed summary');
  expect((await readGeminiHistory(config)).chats[0]!.title).toBe(
    'Changed summary',
  );
  expect(await manageNativeChat(config, gemini, 'delete')).toBe('completed');
  expect((await readGeminiHistory(config)).chats).toEqual([]);
});

it.skipIf(process.platform !== 'win32')(
  'renames, archives, restores and deletes a Claude session through its enumerated native paths',
  async () => {
    const root = path.join(config.dataDir, 'claude');
    const metadata = path.join(root, 'account/org/local_invented-session.json');
    const transcripts = path.join(config.dataDir, 'transcripts');
    const transcript = path.join(
      transcripts,
      'invented-project/invented-cli-session.jsonl',
    );
    config.claudeSessionRoots = [root];
    config.claudeTranscriptRoot = transcripts;
    await mkdir(path.dirname(metadata), { recursive: true });
    await mkdir(path.dirname(transcript), { recursive: true });
    await writeFile(
      metadata,
      JSON.stringify({
        sessionId: 'local_invented-session',
        cliSessionId: 'invented-cli-session',
        title: chat.title,
        cwd: 'C:/Invented/Project',
        createdAt: 1000,
        lastActivityAt: 2000,
      }),
    );
    await writeFile(
      transcript,
      JSON.stringify({
        type: 'assistant',
        message: { content: 'Invented answer', stop_reason: 'end_turn' },
      }) + '\n',
    );
    const read = () =>
      readCentralSources([centralSources(config).claude], config);
    expect((await read())[0]?.ok).toBe(true);
    const claude = {
      ...chat,
      source: 'claude' as const,
      key: 'claude:local_invented-session',
      nativeId: 'local_invented-session',
    };
    await renameNativeChat(config, claude, 'Renamed native session');
    expect(await manageNativeChat(config, claude, 'archive')).toBe('completed');
    const archived = (await read())[0]!;
    expect(archived.ok && archived.chats[0]?.archived).toBe(true);
    expect(await manageNativeChat(config, claude, 'unarchive')).toBe(
      'completed',
    );
    expect(await manageNativeChat(config, claude, 'delete')).toBe('completed');
    await expect(stat(metadata)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(transcript)).rejects.toMatchObject({ code: 'ENOENT' });
  },
);
