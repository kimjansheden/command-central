import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assistantEndTurn,
  assistantToolUse,
  transcriptLines,
  writeClaudeSession,
} from '../chat-core/main/sources/__fixtures__/claudeFixture';
import type { ConversationPage } from '../chat-core/shared/contracts';
import { encodeProjectDir } from '../chat-core/main/sources/claude/transcriptTail';
import type { Chat, SearchResults, Snapshot } from '../types';
import { livePurgeDeps, purgeArchivedChats } from './archivePurge';
import type { CentralConfig, CentralRequest } from './config';
import { dispatchCentral } from './dispatch';
import { createProviderChat } from './launchers';
import { orderInventory } from './orderOwners';
import { sendOrderReminder } from './orderReminders';
import { reportingChat } from './orderReports';
import { withThreadUsage } from './threadUsage';
import { deliverCentralMessage, openCentralLink } from './transport';

vi.mock('./transport', () => ({
  auditCentralMessage: vi.fn(),
  deliverCentralMessage: vi.fn(),
  openCentralLink: vi.fn(),
  refreshCentralReceipts: (_config: unknown, receipts: unknown) => receipts,
}));

// All ids, names and texts are invented.
const SESSION = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const KEY = `claude-cli:${SESSION}`;
const TITLE = 'Synthetic start';
let root: string;
let folder: string;
let config: CentralConfig;

const transcriptOf = (id: string) =>
  path.join(
    config.claudeTranscriptRoot,
    encodeProjectDir(folder),
    `${id}.jsonl`,
  );

async function writeTranscript(
  id: string,
  ...entries: Record<string, unknown>[]
): Promise<void> {
  await mkdir(path.dirname(transcriptOf(id)), { recursive: true });
  await writeFile(transcriptOf(id), transcriptLines(...entries));
}

/** How the bridge is told to start the next turn of a chat whose process has ended. */
const RESUMED = ['--cli-resume', '--cli-permission-mode', 'acceptEdits'];

/** Records a start as the session launcher reports it. */
async function start(
  id = SESSION,
  title = TITLE,
  mode: string | null = 'acceptEdits',
): Promise<void> {
  const record = await createProviderChat(
    config,
    {
      action: 'create-chat',
      requestId: crypto.randomUUID(),
      provider: 'claude',
      folder,
      title,
      prompt: 'Synthetic assignment',
    },
    () =>
      Promise.resolve(
        JSON.stringify({
          working: true,
          sessionId: id,
          transcriptPermissionMode: mode,
        }),
      ),
  );
  expect(record.state).toBe('created');
}

const snapshot = async () =>
  (await dispatchCentral(config, { action: 'snapshot' })) as Snapshot;
const chatsOf = (data: Snapshot) => data.chats.map((chat) => chat.key);
const read = async (cursor: { before?: string; after?: string } = {}) =>
  (await dispatchCentral(config, {
    action: 'conversation',
    chatKey: KEY,
    ...cursor,
  })) as ConversationPage;

type Manage = Extract<CentralRequest, { action: 'manage-chats' }>;
async function manage(
  operation: Manage['operation'],
  requestId: string = crypto.randomUUID(),
  title = TITLE,
): Promise<string | undefined> {
  const receipt = (await dispatchCentral(config, {
    action: 'manage-chats',
    requestId,
    operation,
    targets: [{ key: KEY, title }],
    ...(operation === 'delete' ? { confirmDelete: true } : {}),
  })) as { results: { status: string }[] };
  return receipt.results[0]?.status;
}

/** Claude Desktop's own record of the same session, as it looks once the app has taken it over. */
const desktopRecord = (cliSessionId = SESSION) =>
  writeClaudeSession(config.claudeSessionRoots[0]!, {
    sessionId: 'local_synthetic-desktop',
    cliSessionId,
    title: 'Synthetic Desktop title',
    cwd: folder,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
  });

beforeEach(async () => {
  vi.resetAllMocks();
  root = await mkdtemp(path.join(os.tmpdir(), 'central-claude-start-test-'));
  folder = path.join(root, 'project');
  config = {
    dataDir: path.join(root, 'data'),
    orderRegisterDir: path.join(root, 'data'),
    codexHome: path.join(root, 'codex'),
    claudeSessionRoots: [path.join(root, 'desktop')],
    claudeTranscriptRoot: path.join(root, 'claude', 'projects'),
    skillsRoot: root,
    relations: [],
  };
  for (const dir of [
    folder,
    config.dataDir,
    config.codexHome,
    ...config.claudeSessionRoots,
    config.claudeTranscriptRoot,
  ])
    await mkdir(dir, { recursive: true });
  vi.mocked(deliverCentralMessage).mockResolvedValue({
    status: 'pending',
    id: 'synthetic-message',
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

// The provider-store adapters construct Windows paths.
describe.skipIf(process.platform !== 'win32')(
  'a Claude session Command Central started',
  () => {
    it('is listed with its live status, and no other session in the store is', async () => {
      await start();
      await writeTranscript(OTHER, assistantEndTurn);
      const only = async () => {
        const { chats } = await snapshot();
        expect(chats).toHaveLength(1);
        return chats[0]!;
      };
      expect(await only()).toMatchObject({
        key: KEY,
        source: 'claude-cli',
        cliSessionId: SESSION,
        title: TITLE,
        status: 'unknown',
        href: null,
      });
      await writeTranscript(SESSION, assistantToolUse);
      expect((await only()).status).toBe('working');
      await writeTranscript(SESSION, assistantEndTurn);
      expect((await only()).status).toBe('idle');
    });

    it('is read, paged and followed from its transcript, and unlisted sessions are refused', async () => {
      await start();
      const line = (n: number) => ({
        type: 'user',
        uuid: `synthetic-${n}`,
        message: { content: `Synthetic message ${n}` },
      });
      const lines = Array.from({ length: 70 }, (_, n) => line(n));
      await writeTranscript(SESSION, ...lines);
      const latest = await read();
      expect(latest.items.at(-1)?.text).toBe('Synthetic message 69');
      const older = await read({ before: latest.before! });
      expect(older.items[0]?.text).toBe('Synthetic message 0');
      await writeTranscript(SESSION, ...lines, line(70));
      const change = await read({ after: latest.after! });
      expect(change).toMatchObject({
        delta: true,
        running: true,
        items: [{ text: 'Synthetic message 70' }],
      });
      await writeTranscript(OTHER, line(0));
      await expect(
        dispatchCentral(config, {
          action: 'conversation',
          chatKey: `claude-cli:${OTHER}`,
        }),
      ).rejects.toThrow('unavailable');
    });

    it('is answered at its session id without a Desktop session, and cannot be opened by link', async () => {
      await start();
      expect(
        await dispatchCentral(config, {
          action: 'send',
          requestId: crypto.randomUUID(),
          chatKeys: [KEY],
          message: 'Synthetic reply',
        }),
      ).toMatchObject({ results: [{ key: KEY, status: 'pending' }] });
      expect(deliverCentralMessage).toHaveBeenCalledExactlyOnceWith(
        config,
        SESSION,
        'Synthetic reply',
        undefined,
        undefined,
        undefined,
        RESUMED,
      );
      await expect(
        dispatchCentral(config, { action: 'open', chatKey: KEY }),
      ).rejects.toThrow('link');
      expect(openCentralLink).not.toHaveBeenCalled();
    });

    it('stays one chat with its family and tags when Claude Desktop records the same session', async () => {
      await start();
      await writeTranscript(SESSION, assistantEndTurn);
      await snapshot();
      await dispatchCentral(config, {
        action: 'save-group',
        group: { id: 'synthetic', name: 'Synthetic family', chatKeys: [KEY] },
      });
      await dispatchCentral(config, {
        action: 'tag-chats',
        chatKeys: [KEY],
        tags: ['synthetic tag'],
        mode: 'add',
      });
      await desktopRecord();
      const data = await snapshot();
      expect(data.chats).toMatchObject([{ key: KEY, title: TITLE }]);
      expect(data.groups).toMatchObject([{ chatKeys: [KEY] }]);
      expect(data.chatTags?.[KEY]).toEqual(['synthetic tag']);
      // A Desktop record of any other session is a chat of its own.
      await desktopRecord(OTHER);
      expect(chatsOf(await snapshot()).sort()).toEqual([
        KEY,
        'claude:local_synthetic-desktop',
      ]);
    });

    it('is renamed in its launch record, except while it works or when its title has changed', async () => {
      await start();
      const rename = async (before: string, after: string) =>
        (
          (await dispatchCentral(config, {
            action: 'rename-chats',
            requestId: crypto.randomUUID(),
            changes: [{ key: KEY, before, after }],
          })) as { results: { status: string }[] }
        ).results[0]?.status;
      await writeTranscript(SESSION, assistantToolUse);
      expect(await rename(TITLE, 'Too early')).toBe('indeterminate');
      await writeTranscript(SESSION, assistantEndTurn);
      expect(await rename('Another title', 'Conflicting')).toBe('conflict');
      expect(await rename(TITLE, 'Nytt namn – åäö')).toBe('renamed');
      expect((await snapshot()).chats[0]?.title).toBe('Nytt namn – åäö');
    });

    it('is archived and restored in its launch record', async () => {
      await start();
      await writeTranscript(SESSION, assistantToolUse);
      expect(await manage('archive')).toBe('blocked');
      await writeTranscript(SESSION, assistantEndTurn);
      expect(await manage('archive')).toBe('completed');
      expect(chatsOf(await snapshot())).toEqual([]);
      expect((await orderInventory(config)).owners).toMatchObject([
        { key: KEY, archived: true },
      ]);
      expect(await manage('unarchive')).toBe('completed');
      expect(chatsOf(await snapshot())).toEqual([KEY]);
    });

    it('is deleted with its transcript and does not return', async () => {
      await start();
      await writeTranscript(SESSION, assistantToolUse);
      expect(await manage('delete')).toBe('blocked');
      expect(chatsOf(await snapshot())).toEqual([KEY]);
      await writeTranscript(SESSION, assistantEndTurn);
      expect(await manage('delete', undefined, 'Another title')).toBe(
        'conflict',
      );
      expect(chatsOf(await snapshot())).toEqual([KEY]);

      const requestId = crypto.randomUUID();
      expect(await manage('delete', requestId)).toBe('completed');
      await expect(stat(transcriptOf(SESSION))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(chatsOf(await snapshot())).toEqual([]);
      // Neither a late transcript nor Claude Desktop's record brings it back, and the receipt is replayed.
      await writeTranscript(SESSION, assistantEndTurn);
      await desktopRecord();
      expect(await manage('delete', requestId)).toBe('completed');
      expect(chatsOf(await snapshot())).toEqual([]);
      expect((await stat(transcriptOf(SESSION))).isFile()).toBe(true);
      await expect(read()).rejects.toThrow('unavailable');
    });

    it('is kept when its transcript resolves outside the transcript store', async () => {
      await start();
      const outside = path.join(root, 'outside');
      await mkdir(outside);
      await symlink(outside, path.dirname(transcriptOf(SESSION)), 'junction');
      await writeFile(transcriptOf(SESSION), transcriptLines(assistantEndTurn));
      expect(await manage('delete')).toBe('indeterminate');
      expect((await stat(transcriptOf(SESSION))).isFile()).toBe(true);
      expect(chatsOf(await snapshot())).toEqual([KEY]);
    });

    it('reports an unreadable launch record as this source only', async () => {
      await start();
      await desktopRecord(OTHER);
      await writeFile(
        path.join(config.dataDir, `launch-${OTHER}.json`),
        'not JSON',
      );
      const data = await snapshot();
      expect(chatsOf(data)).toEqual(['claude:local_synthetic-desktop']);
      expect(
        Object.fromEntries(data.sources.map(({ source, ok }) => [source, ok])),
      ).toMatchObject({ claude: true, 'claude-cli': false });
    });

    it('owns orders, receives reminders and reports under its key', async () => {
      await start();
      const { owners, chats } = await orderInventory(config);
      expect(owners).toMatchObject([
        { key: KEY, source: 'claude-cli', canOverride: false, href: null },
      ]);
      expect(owners[0]?.overrideReason).toMatch(/^Claude/);
      expect(reportingChat(chats, SESSION).key).toBe(KEY);
      expect(
        await sendOrderReminder(config, owners[0]!, {
          prompt: 'Synthetic reminder',
        } as Parameters<typeof sendOrderReminder>[2]),
      ).toEqual({ status: 'queued' });
      expect(deliverCentralMessage).toHaveBeenCalledExactlyOnceWith(
        config,
        SESSION,
        'Synthetic reminder',
        undefined,
        undefined,
        undefined,
        RESUMED,
      );
    });

    it('leaves the wake to the bridge when no permission mode was reported', async () => {
      await start(SESSION, TITLE, null);
      await dispatchCentral(config, {
        action: 'send',
        requestId: crypto.randomUUID(),
        chatKeys: [KEY],
        message: 'Synthetic reply',
      });
      expect(vi.mocked(deliverCentralMessage).mock.calls[0]?.[6]).toEqual([]);
    });

    it('counts an answer soon after the start as activity', async () => {
      await start();
      const before = (await snapshot()).chats[0]!.touchedAtMs;
      await writeTranscript(SESSION, {
        ...assistantEndTurn,
        timestamp: new Date(before + 5000).toISOString(),
      });
      expect((await snapshot()).chats[0]!.touchedAtMs).toBe(before + 5000);
    });

    it('is found by its message content', async () => {
      await start();
      await writeTranscript(SESSION, {
        type: 'assistant',
        uuid: 'synthetic-answer',
        message: {
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Findable synthetic phrase' }],
        },
      });
      await snapshot();
      await vi.waitFor(async () => {
        const found = (await dispatchCentral(config, {
          action: 'search',
          query: 'findable synthetic',
        })) as SearchResults;
        expect(found.pending).toBe(false);
        expect(found.matches.map((match) => match.key)).toEqual([KEY]);
      });
    });

    it('shows the usage reported for its session id', async () => {
      await start();
      await writeFile(
        path.join(root, 'thread-usage.json'),
        JSON.stringify({
          version: 1,
          provider: 'claude',
          asOf: 1_700_000_000,
          window: null,
          threads: [
            { id: SESSION, parent: null, tokens: 30, usd: 0.1, weight: null },
          ],
        }),
      );
      vi.stubEnv('CLAUDE_USAGE_OUTPUT', root);
      vi.stubEnv('CODEX_USAGE_OUTPUT', '');
      const { chats } = (await withThreadUsage(await snapshot())) as {
        chats: Chat[];
      };
      expect(chats[0]?.usage?.parts[0]?.tokens).toBe(30);
    });

    it('is purged after archiving once its transcript is backed up', async () => {
      await start();
      await writeTranscript(SESSION, assistantEndTurn);
      expect(await manage('archive')).toBe('completed');
      const backup = path.join(root, 'backup');
      const transcript = transcriptOf(SESSION);
      const info = await stat(transcript, { bigint: true });
      const name = path
        .relative(path.dirname(config.claudeTranscriptRoot), transcript)
        .replaceAll('\\', '/');
      const files: [string, string][] = [
        [
          '.state.json',
          JSON.stringify({
            source_files: {
              [name]: {
                size: Number(info.size),
                mtime_ns: Number(info.mtimeNs),
              },
            },
          }),
        ],
        [
          '.md_state.json',
          JSON.stringify({ sessions: { [SESSION]: { rel: 'export.md' } } }),
        ],
        ['export.md', 'Synthetic export'],
        [`current/${name}`, await readFile(transcript, 'utf8')],
        [
          'receipts/synthetic.json',
          JSON.stringify({
            lastAttemptStatus: 'succeeded',
            source: config.claudeTranscriptRoot,
            snapshotId: 'synthetic-snapshot',
            snapshotStartedAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        ],
      ];
      for (const [file, content] of files) {
        await mkdir(path.dirname(path.join(backup, file)), { recursive: true });
        await writeFile(path.join(backup, file), content);
      }
      const rows = await purgeArchivedChats(
        config,
        {
          codexBackupDir: backup,
          claudeBackupDir: backup,
          kopiaReceiptDir: path.join(backup, 'receipts'),
          apply: true,
        },
        livePurgeDeps(config, () => Promise.reject(new Error('unused'))),
      );
      expect(rows).toMatchObject([{ key: KEY, status: 'deleted' }]);
      await expect(stat(transcript)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await orderInventory(config)).owners).toEqual([]);
    });
  },
);
