import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig } from './config';
import { CentralRequestSchema } from './config';
import {
  manageChats,
  readLifecyclePreferences,
  readLifecycleProgress,
} from './chatLifecycle';
import type { Chat } from '../types';

let config: CentralConfig;
const key = 'codex:70000000-0000-4000-8000-000000000001';
const chat: Chat = {
  key,
  nativeId: key.slice(6),
  source: 'codex',
  title: 'Invented lifecycle task',
  project: 'Invented project',
  status: 'idle',
  touchedAtMs: 1000,
  href: null,
};
const request = {
  action: 'manage-chats' as const,
  requestId: '70000000-0000-4000-8000-000000000002',
  operation: 'delete' as const,
  targets: [{ key, title: chat.title }],
  confirmDelete: true,
};

beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-lifecycle-test-'));
  config = {
    dataDir: dir,
    orderRegisterDir: dir,
    codexHome: dir,
    claudeSessionRoots: [dir],
    claudeTranscriptRoot: dir,
    relations: [],
  };
});
afterEach(async () => {
  await rm(config.dataDir, { recursive: true, force: true });
});

it('requires an explicit reviewed deletion at both schema and dispatcher boundaries', async () => {
  const unconfirmed = { ...request, confirmDelete: false };
  expect(CentralRequestSchema.safeParse(unconfirmed).success).toBe(false);
  const manage = vi.fn();
  await expect(
    manageChats(config, unconfirmed, [chat], manage),
  ).rejects.toThrow('confirmation');
  expect(manage).not.toHaveBeenCalled();
  expect(await readdir(config.dataDir)).toEqual([]);
});

it('records intent before deletion and never repeats a native action for the same request id', async () => {
  const manage = vi.fn(async () => {
    expect(
      await readFile(
        path.join(config.dataDir, `lifecycle-${request.requestId}.json`),
        'utf8',
      ),
    ).toContain('running');
    expect((await readLifecyclePreferences(config)).deleteRequested).toEqual([
      key,
    ]);
    return 'completed' as const;
  });
  const receipt = await manageChats(config, request, [chat], manage);
  expect(receipt.results[0]?.status).toBe('completed');
  expect(await manageChats(config, request, [], manage)).toEqual(receipt);
  expect(manage).toHaveBeenCalledTimes(1);
  await expect(
    manageChats(config, { ...request, operation: 'archive' }, [chat], manage),
  ).rejects.toThrow('reused');
});

it('keeps stale names, running chats and unsupported provider actions distinct from native success', async () => {
  const more = [
    chat,
    { ...chat, key: 'claude:local_running', status: 'working' },
    {
      ...chat,
      key: 'gemini:70000000-0000-4000-8000-000000000003',
      source: 'gemini' as const,
    },
  ];
  const targets = more.map(({ key, title }) => ({ key, title }));
  targets[0]!.title = 'Stale name';
  const manage = vi.fn().mockResolvedValue('unsupported');
  const receipt = await manageChats(
    config,
    { ...request, operation: 'archive', targets },
    more,
    manage,
  );
  expect(receipt.results.map((row) => row.status)).toEqual([
    'conflict',
    'blocked',
    'unsupported',
  ]);
  expect(manage).toHaveBeenCalledTimes(1);
  expect((await readLifecyclePreferences(config)).deleteRequested).toEqual([]);
});

it('preserves interrupted and provider-confirmation outcomes without resubmission', async () => {
  const manage = vi.fn().mockResolvedValue('awaiting-confirmation');
  expect(
    (await manageChats(config, request, [chat], manage)).results[0]?.status,
  ).toBe('awaiting-confirmation');
  await writeFile(
    path.join(config.dataDir, `lifecycle-${request.requestId}.json`),
    JSON.stringify({
      requestId: request.requestId,
      operation: request.operation,
      results: [{ key, title: chat.title, status: 'pending' }],
    }),
  );
  expect(
    (await manageChats(config, request, [chat], manage)).results[0]?.status,
  ).toBe('indeterminate');
  expect(manage).toHaveBeenCalledTimes(1);
});

it.each(['archive', 'unarchive'] as const)(
  'does not call the provider when %s is already satisfied',
  async (operation) => {
    const manage = vi.fn();
    const receipt = await manageChats(
      config,
      { ...request, operation },
      [{ ...chat, archived: operation === 'archive' }],
      manage,
    );
    expect(receipt.results[0]?.status).toBe('completed');
    expect(manage).not.toHaveBeenCalled();
  },
);

it('exposes completed, running and queued targets before a batch has finished', async () => {
  const second = { ...chat, key: 'codex:70000000-0000-4000-8000-000000000003' };
  const third = { ...chat, key: 'codex:70000000-0000-4000-8000-000000000004' };
  const chats = [chat, second, third];
  let finish!: (status: 'completed') => void;
  let onStarted!: () => void;
  const proceed = new Promise<'completed'>((resolve) => {
    finish = resolve;
  });
  const started = new Promise<void>((resolve) => {
    onStarted = resolve;
  });
  const manage = vi
    .fn()
    .mockResolvedValueOnce('completed')
    .mockImplementationOnce(() => {
      onStarted();
      return proceed;
    })
    .mockResolvedValue('completed');
  expect(await readLifecycleProgress(config, request.requestId)).toBeNull();
  const pending = manageChats(
    config,
    {
      ...request,
      operation: 'archive',
      targets: chats.map(({ key, title }) => ({ key, title })),
    },
    chats,
    manage,
  );
  try {
    await started;
    const progress = await readLifecycleProgress(config, request.requestId);
    expect(progress?.results.map((row) => row.status)).toEqual([
      'completed',
      'running',
      'pending',
    ]);
  } finally {
    finish('completed');
    await pending;
  }
  expect(
    (await readLifecycleProgress(config, request.requestId))?.results.every(
      (row) => row.status === 'completed',
    ),
  ).toBe(true);
});
