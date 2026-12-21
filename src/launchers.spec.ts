import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig, CentralRequest } from './config';
import { createProviderChat, readCreatedChats, runGemini } from './launchers';
import { auditCentralMessage } from './transport';

vi.mock('./transport', () => ({ auditCentralMessage: vi.fn() }));
let config: CentralConfig;
const run = vi.fn();
let request: Extract<CentralRequest, { action: 'create-chat' }>;
beforeEach(async () => {
  vi.resetAllMocks();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-launch-test-'));
  config = {
    dataDir: dir,
    orderRegisterDir: dir,
    codexHome: dir,
    claudeSessionRoots: [dir],
    claudeTranscriptRoot: dir,
    relations: [],
    skillsRoot: dir,
    codexCallerThreadId: '10000000-0000-4000-8000-000000000009',
    geminiCommand: ['synthetic-gemini', '--synthetic-prefix'],
  };
  request = {
    action: 'create-chat',
    requestId: '10000000-0000-4000-8000-000000000005',
    provider: 'codex',
    folder: dir,
    title: 'Synthetic task',
    prompt: 'Synthetic first message',
  };
});
afterEach(async () => {
  expect(path.dirname(config.dataDir)).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(config.dataDir)).toMatch(/^central-launch-test-/);
  await rm(config.dataDir, { recursive: true, force: true });
});

it('uses the native Codex launcher once and retains only metadata', async () => {
  run.mockResolvedValue(
    JSON.stringify({
      threadId: '10000000-0000-4000-8000-000000000001',
      firstAnswer: 'PRIVATE SYNTHETIC ANSWER',
    }),
  );
  const result = await createProviderChat(
    config,
    { ...request, model: 'synthetic-model', effort: 'high' },
    run,
  );
  expect(result.state).toBe('created');
  expect(result.chat?.source).toBe('codex');
  expect(run.mock.calls[0]?.[1]).toContain('--caller-thread-id');
  expect(run.mock.calls[0]?.[1]).toContain('synthetic-model');
  expect(run.mock.calls[0]?.[1]).toContain('high');
  expect((await createProviderChat(config, request, run)).reused).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(await readCreatedChats(config))).not.toContain(
    'PRIVATE',
  );
  expect(await readdir(path.join(config.dataDir, 'launch-input'))).toEqual([]);
});

it('imports Claude into Desktop through the existing launcher and resumes Gemini through its CLI', async () => {
  run.mockResolvedValue(
    JSON.stringify({
      imported: true,
      desktopSessionId: 'local_synthetic-launch',
    }),
  );
  const claude = await createProviderChat(
    config,
    { ...request, provider: 'claude' },
    run,
  );
  expect(claude.chat?.key).toBe('claude:local_synthetic-launch');
  expect(run.mock.calls[0]?.[0]).toBe('powershell.exe');
  const gemini = await createProviderChat(
    config,
    { ...request, requestId: crypto.randomUUID(), provider: 'gemini' },
    run,
  );
  expect(gemini.chat?.source).toBe('gemini');
  expect(run.mock.calls[1]?.[1]).toContain('--session-id');
  await runGemini(
    config,
    request.folder,
    gemini.chat!.nativeId,
    'Synthetic continuation',
    true,
    run,
  );
  expect(run.mock.calls[2]?.[1]).toContain('--resume');
});

it('does not launch after an audit rejection and records uncertainty without retrying', async () => {
  vi.mocked(auditCentralMessage).mockRejectedValueOnce(
    new Error('Synthetic rejection'),
  );
  await expect(createProviderChat(config, request, run)).rejects.toThrow(
    'Synthetic rejection',
  );
  expect(run).not.toHaveBeenCalled();
  run.mockRejectedValue(new Error('Synthetic disconnected launcher'));
  expect((await createProviderChat(config, request, run)).state).toBe(
    'indeterminate',
  );
  await createProviderChat(config, request, run);
  expect(run).toHaveBeenCalledTimes(1);
});

it.each(['codex', 'claude'] as const)(
  'omits a forced name for an unnamed %s chat',
  async (provider) => {
    run.mockResolvedValue(
      JSON.stringify(
        provider === 'codex'
          ? { threadId: '10000000-0000-4000-8000-000000000001' }
          : { imported: true, desktopSessionId: 'local_synthetic-unnamed' },
      ),
    );
    await createProviderChat(
      config,
      { ...request, provider, title: undefined },
      run,
    );
    expect(run.mock.calls[0]?.[1]).not.toContain('--title');
    expect(run.mock.calls[0]?.[1]).not.toContain('-Name');
  },
);

it('retains Gemini model and effort for both creation and later messages', async () => {
  run.mockResolvedValue('{}');
  const choice = {
    ...request,
    provider: 'gemini' as const,
    model: 'synthetic-model',
    effort: 'low',
  };
  const created = await createProviderChat(config, choice, run);
  expect(created).toMatchObject({
    state: 'created',
    model: choice.model,
    effort: choice.effort,
  });
  const createdArgs = run.mock.calls[0]![1] as string[];
  expect(createdArgs).toContain('--effort');
  expect(createdArgs).toContain('low');
  expect(createdArgs).toContain('synthetic-gemini');
  expect(createdArgs).toContain('--synthetic-prefix');
  expect(createdArgs).toContain('--session-id');
  const saved = (await readCreatedChats(config))[0]!;
  await runGemini(
    config,
    saved.folder,
    saved.chat!.nativeId,
    'Synthetic continuation',
    true,
    run,
    saved,
  );
  expect(run.mock.calls[1]![1]).toEqual(
    expect.arrayContaining([
      '--effort',
      'low',
      '--model',
      'synthetic-model',
      '--resume',
    ]),
  );
});
