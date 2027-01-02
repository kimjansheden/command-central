import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readChatSettings, validateChatSettings } from './chatSettings';
import { CentralRequestSchema, type CentralConfig } from './config';
import { applyDesktopSettings } from './desktopSettings';
import { dispatchCentral } from './dispatch';
import {
  auditCentralMessage,
  deliverCentralMessage,
  openCentralLink,
} from './transport';
import { readCentralReceipts, withCentralLock } from './storage';
import { syntheticChat } from './testFixtures';
import { saveAttachment } from './attachments';
import { normalizePath } from '../chat-core/main/sources/paths.ts';
import type { Snapshot } from '../types';

const claudeNativeId = 'local_10000000-0000-4000-8000-000000000003';
const claudeKey = `claude:${claudeNativeId}`;

/** A folder that exists, written as the provider stores' readers write it. */
const projectRoot = vi.hoisted(() =>
  process.cwd().replaceAll('\\', '/').toLowerCase(),
);

vi.mock('./sources', () => ({
  centralSources: () => ({}),
  claudeMailboxTarget: (_sources: unknown, nativeId: string) =>
    nativeId === claudeNativeId ? 'synthetic-claude-mailbox' : null,
  readCentralSources: () => [
    {
      ok: true,
      source: 'codex',
      readAtMs: 30,
      chats: [
        syntheticChat(),
        {
          ...syntheticChat(),
          key: 'codex:10000000-0000-4000-8000-000000000002',
          nativeId: '10000000-0000-4000-8000-000000000002',
          title: 'Invented archived task',
          archived: true,
        },
      ],
      codexProjects: [
        {
          id: 'synthetic-project',
          name: 'Synthetic project',
          roots: [projectRoot],
        },
      ],
    },
    {
      ok: true,
      source: 'claude',
      readAtMs: 30,
      chats: [
        {
          ...syntheticChat(),
          source: 'claude',
          key: claudeKey,
          nativeId: claudeNativeId,
        },
      ],
      codexProjects: [],
    },
  ],
}));
vi.mock('./chatSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chatSettings')>()),
  readChatSettings: vi.fn(),
  validateChatSettings: vi.fn((_config, _chatKey, settings) =>
    Promise.resolve(settings),
  ),
}));
vi.mock('./desktopSettings', () => ({ applyDesktopSettings: vi.fn() }));
vi.mock('./transport', () => ({
  auditCentralMessage: vi.fn(),
  deliverCentralMessage: vi.fn(),
  openCentralLink: vi.fn(),
  refreshCentralReceipts: (_config: unknown, receipts: unknown) => receipts,
}));

let config: CentralConfig;
const request = {
  action: 'send' as const,
  requestId: '20000000-0000-4000-8000-000000000001',
  chatKeys: ['codex:10000000-0000-4000-8000-000000000001'],
  message: 'Synthetic operator instruction',
};
beforeEach(async () => {
  vi.resetAllMocks();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-dispatch-test-'));
  config = {
    dataDir: dir,
    orderRegisterDir: dir,
    codexHome: dir,
    claudeSessionRoots: [dir],
    claudeTranscriptRoot: dir,
    relations: [],
  };
  vi.mocked(deliverCentralMessage).mockResolvedValue({
    status: 'pending',
    id: 'synthetic-message-id',
  });
});
afterEach(async () => {
  await rm(config.dataDir, { recursive: true, force: true });
});

it('opens a validated chat while the collection lock is held, without source scans or message delivery', async () => {
  await withCentralLock(config, async () => {
    expect(
      await dispatchCentral(config, {
        action: 'open',
        chatKey: request.chatKeys[0]!,
      }),
    ).toEqual({ ok: true });
  });
  expect(openCentralLink).toHaveBeenCalledExactlyOnceWith(
    'codex://threads/10000000-0000-4000-8000-000000000001',
  );
  expect(await readdir(config.dataDir)).toEqual([]);
  expect(deliverCentralMessage).not.toHaveBeenCalled();
});

it('never publishes archived provider records in a snapshot', async () => {
  const result = await dispatchCentral(config, { action: 'snapshot' });
  expect(result).toMatchObject({
    chats: [{ key: claudeKey }, { key: request.chatKeys[0] }],
  });
  expect(JSON.stringify(result)).not.toContain('Invented archived task');
});

describe('creating a chat', () => {
  const create = {
    action: 'create-chat' as const,
    requestId: request.requestId,
    provider: 'codex' as const,
    prompt: 'Synthetic assignment',
  };

  it.runIf(process.platform === 'win32')(
    'lists where a chat can start and refuses a Codex chat elsewhere before anything is recorded',
    async () => {
      const snapshot = await dispatchCentral(config, { action: 'snapshot' });
      expect(snapshot).toMatchObject({
        projects: [
          { name: 'Synthetic project', folder: projectRoot, codex: true },
        ],
      });
      const before = await readdir(config.dataDir);
      await expect(
        dispatchCentral(config, { ...create, folder: config.dataDir }),
      ).rejects.toThrow('Codex startar bara chattar i projekt');
      expect(await readdir(config.dataDir)).toEqual(before);
    },
  );

  it('names a missing folder rather than a model that cannot be checked in it', async () => {
    const folder = path.join(config.dataDir, 'missing');
    await expect(
      dispatchCentral(config, {
        ...create,
        provider: 'gemini',
        folder,
        model: 'synthetic-model',
      }),
    ).rejects.toThrow(`Projektmappen finns inte på datorn: ${folder}`);
  });

  it('answers a repeated request with its recorded outcome and lists that chat under its folder', async () => {
    const nativeId = '10000000-0000-4000-8000-000000000009';
    const folder = path.join(config.dataDir, 'Removed');
    await writeFile(
      path.join(config.dataDir, `launch-${create.requestId}.json`),
      JSON.stringify({
        requestId: create.requestId,
        state: 'created',
        folder,
        chat: {
          key: `codex:${nativeId}`,
          source: 'codex',
          nativeId,
          title: 'Synthetic created chat',
          project: 'Removed',
          status: 'unknown',
          touchedAtMs: 40,
          href: null,
        },
      }),
    );
    await expect(
      dispatchCentral(config, { ...create, folder }),
    ).resolves.toMatchObject({ reused: true, chat: { nativeId } });
    const { chats } = (await dispatchCentral(config, {
      action: 'snapshot',
    })) as Snapshot;
    expect(chats.find((chat) => chat.nativeId === nativeId)?.project).toBe(
      normalizePath(folder),
    );
  });
});

it('rejects malformed and unsupported provider links before starting a native launcher', async () => {
  for (const chatKey of [
    'codex:invalid',
    'claude:../../other',
    'gemini:10000000-0000-4000-8000-000000000001',
  ]) {
    await expect(
      dispatchCentral(config, { action: 'open', chatKey }),
    ).rejects.toThrow('link');
  }
  expect(openCentralLink).not.toHaveBeenCalled();
});

it('sends once per request id and preserves a pending outcome without claiming delivery', async () => {
  const result = await dispatchCentral(config, request);
  expect(await dispatchCentral(config, request)).toEqual(result);
  expect(auditCentralMessage).toHaveBeenCalledExactlyOnceWith(
    config,
    request.message,
  );
  expect(deliverCentralMessage).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).toContain('pending');
  expect(JSON.stringify(result)).not.toContain(request.message);
});

it('audits the operator text and delivers it with the stored attachment paths', async () => {
  const stored = await saveAttachment(config.dataDir, {
    name: 'photo.jpg',
    data: Buffer.from('synthetic').toString('base64'),
  });
  await dispatchCentral(config, {
    ...request,
    requestId: '20000000-0000-4000-8000-000000000003',
    attachments: [stored!.id],
  });
  expect(auditCentralMessage).toHaveBeenCalledExactlyOnceWith(
    config,
    request.message,
  );
  const delivered = vi.mocked(deliverCentralMessage).mock.calls[0]?.[2];
  expect(delivered).toContain(request.message);
  expect(delivered).toContain(
    path.join(config.dataDir, 'attachments', stored!.id, 'photo.jpg'),
  );
});

it('keeps a queued Claude receipt when the same send is retried', async () => {
  vi.mocked(deliverCentralMessage).mockResolvedValue({
    status: 'pending',
    id: 'synthetic-claude-receipt',
  });
  const send = { ...request, chatKeys: [claudeKey] };
  const result = await dispatchCentral(config, send);
  expect(result).toMatchObject({
    results: [
      { key: claudeKey, status: 'pending', id: 'synthetic-claude-receipt' },
    ],
  });
  expect(await dispatchCentral(config, send)).toEqual(result);
  expect(deliverCentralMessage).toHaveBeenCalledExactlyOnceWith(
    config,
    'synthetic-claude-mailbox',
    request.message,
    claudeNativeId,
    undefined,
    undefined,
    [],
  );
  expect(openCentralLink).not.toHaveBeenCalled();
});

it('sends nothing when the exact message audit rejects it', async () => {
  vi.mocked(auditCentralMessage).mockRejectedValue(
    new Error('synthetic rejection'),
  );
  await expect(dispatchCentral(config, request)).rejects.toThrow(
    'synthetic rejection',
  );
  expect(deliverCentralMessage).not.toHaveBeenCalled();
  expect(
    (await readdir(config.dataDir)).filter((file) =>
      file.startsWith('receipt-'),
    ),
  ).toEqual([]);
});

it('never sends during a snapshot or to an absent recipient', async () => {
  await dispatchCentral(config, { action: 'snapshot' });
  expect(auditCentralMessage).not.toHaveBeenCalled();
  expect(deliverCentralMessage).not.toHaveBeenCalled();
  const result = await dispatchCentral(config, {
    ...request,
    chatKeys: ['claude:local_absent'],
  });
  expect(JSON.stringify(result)).toContain('blocked');
  expect(deliverCentralMessage).not.toHaveBeenCalled();
});

it('records an uncertain outcome after a transport error and never retries it automatically', async () => {
  vi.mocked(deliverCentralMessage).mockRejectedValue(
    new Error('synthetic lost acknowledgment'),
  );
  const first = await dispatchCentral(config, request);
  expect(JSON.stringify(first)).toContain('indeterminate');
  await dispatchCentral(config, request);
  expect(deliverCentralMessage).toHaveBeenCalledTimes(1);
});

const receiptFiles = async () =>
  (await readdir(config.dataDir)).filter((file) => file.startsWith('receipt-'));

it('reads stored chat settings while the collection lock is held', async () => {
  const stored = { model: 'synthetic-large', effort: 'high' };
  vi.mocked(readChatSettings).mockResolvedValue(stored);
  await withCentralLock(config, async () => {
    expect(
      await dispatchCentral(config, {
        action: 'chat-settings',
        chatKey: claudeKey,
      }),
    ).toEqual(stored);
  });
  expect(readChatSettings).toHaveBeenCalledExactlyOnceWith(config, claudeKey);
});

it('sends a reply without a choice with no settings and no check', async () => {
  await dispatchCentral(config, request);
  expect(validateChatSettings).not.toHaveBeenCalled();
  expect(applyDesktopSettings).not.toHaveBeenCalled();
  expect(vi.mocked(deliverCentralMessage).mock.calls[0]?.[6]).toEqual([]);
});

it('sends a Codex switch with the reply itself', async () => {
  const settings = { model: 'synthetic-small', effort: 'low' };
  await dispatchCentral(config, { ...request, ...settings });
  expect(validateChatSettings).toHaveBeenCalledExactlyOnceWith(
    config,
    request.chatKeys[0],
    settings,
  );
  expect(applyDesktopSettings).not.toHaveBeenCalled();
  expect(vi.mocked(deliverCentralMessage).mock.calls[0]?.[6]).toEqual([
    '--model',
    'synthetic-small',
    '--thinking',
    'low',
  ]);
});

it('sends a Codex Daybreak choice with the reply and records what Codex made of it', async () => {
  const id = '50000000-0000-4000-8000-000000000035';
  vi.mocked(deliverCentralMessage).mockResolvedValue({
    status: 'accepted',
    id,
    note: 'Synthetic note',
  });
  const result = await dispatchCentral(config, { ...request, daybreak: false });
  expect(vi.mocked(deliverCentralMessage).mock.calls[0]?.[6]).toEqual([
    '--daybreak',
    'off',
  ]);
  expect(result).toMatchObject({
    results: [{ status: 'sending', id, note: 'Synthetic note' }],
  });
  expect(await readCentralReceipts(config)).toMatchObject([result]);
  // The recorded receipt keeps the note for a retried request.
  expect(
    await dispatchCentral(config, { ...request, daybreak: false }),
  ).toEqual(result);
});

it('refuses an unavailable choice before anything is recorded, switched or sent', async () => {
  vi.mocked(validateChatSettings).mockRejectedValue(
    new Error('Model or effort unavailable'),
  );
  for (const chatKey of [request.chatKeys[0]!, claudeKey])
    await expect(
      dispatchCentral(config, {
        ...request,
        chatKeys: [chatKey],
        effort: 'xhigh',
      }),
    ).rejects.toThrow('Model or effort unavailable');
  expect(applyDesktopSettings).not.toHaveBeenCalled();
  expect(deliverCentralMessage).not.toHaveBeenCalled();
  expect(await receiptFiles()).toEqual([]);
});

it('switches a Claude Desktop chat before its reply and gives the bridge no settings', async () => {
  const settings = { model: 'synthetic-small', effort: 'low' };
  vi.mocked(applyDesktopSettings).mockImplementation(() => {
    expect(deliverCentralMessage).not.toHaveBeenCalled();
    return Promise.resolve(null);
  });
  await dispatchCentral(config, {
    ...request,
    chatKeys: [claudeKey],
    ...settings,
  });
  expect(applyDesktopSettings).toHaveBeenCalledExactlyOnceWith(
    config,
    claudeKey,
    settings,
  );
  expect(vi.mocked(deliverCentralMessage).mock.calls[0]?.[6]).toEqual([]);
});

it('switches to the model id the provider stores, not the alias that was chosen', async () => {
  const stored = { model: 'synthetic-small-1', effort: undefined };
  vi.mocked(validateChatSettings).mockResolvedValue(stored);
  vi.mocked(applyDesktopSettings).mockResolvedValue(null);
  await dispatchCentral(config, {
    ...request,
    chatKeys: [claudeKey],
    model: 'small',
  });
  expect(applyDesktopSettings).toHaveBeenCalledExactlyOnceWith(
    config,
    claudeKey,
    stored,
  );
});

it('blocks the reply with the reason when Claude Desktop was not switched', async () => {
  vi.mocked(applyDesktopSettings).mockResolvedValue('Synthetic reason');
  const send = { ...request, chatKeys: [claudeKey], effort: 'low' };
  const result = await dispatchCentral(config, send);
  expect(result).toMatchObject({
    results: [
      { key: claudeKey, status: 'blocked', reason: 'Synthetic reason' },
    ],
  });
  expect(deliverCentralMessage).not.toHaveBeenCalled();
  // The recorded receipt answers a retried request, with its reason and without another switch.
  expect(await dispatchCentral(config, send)).toEqual(result);
  expect(applyDesktopSettings).toHaveBeenCalledTimes(1);
});

it('accepts a choice for exactly one recipient', () => {
  const accepts = (chatKeys: string[], choice: object) =>
    CentralRequestSchema.safeParse({ ...request, chatKeys, ...choice }).success;
  const several = [request.chatKeys[0]!, claudeKey];
  expect(accepts([claudeKey], { model: 'synthetic', effort: 'low' })).toBe(
    true,
  );
  expect(accepts(several, {})).toBe(true);
  expect(accepts(several, { model: 'synthetic' })).toBe(false);
  expect(accepts(several, { effort: 'low' })).toBe(false);
  expect(accepts([request.chatKeys[0]!], { daybreak: false })).toBe(true);
  expect(accepts(several, { daybreak: false })).toBe(false);
});

it('accepts a Daybreak choice for a new chat only with Codex', () => {
  const accepts = (provider: string) =>
    CentralRequestSchema.safeParse({
      action: 'create-chat',
      requestId: request.requestId,
      provider,
      folder: config.dataDir,
      prompt: 'Synthetic assignment',
      daybreak: true,
    }).success;
  expect(['codex', 'claude', 'gemini'].map(accepts)).toEqual([
    true,
    false,
    false,
  ]);
});
