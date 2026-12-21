import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig } from './config';
import { dispatchCentral } from './dispatch';
import {
  auditCentralMessage,
  deliverCentralMessage,
  openCentralLink,
} from './transport';
import { withCentralLock } from './storage';
import { syntheticChat } from './testFixtures';
import { saveAttachment } from './attachments';

const claudeNativeId = 'local_10000000-0000-4000-8000-000000000003';
const claudeKey = `claude:${claudeNativeId}`;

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
      codexProjects: [],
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
