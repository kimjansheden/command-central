import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig, CentralRequest } from './config';
import { createProviderChat, readCreatedChats, runGemini } from './launchers';
import { normalizePath } from '../chat-core/main/sources/paths.ts';
import { Refused } from './refused';
import { auditCentralMessage } from './transport';

vi.mock('./transport', () => ({ auditCentralMessage: vi.fn() }));
const claudeSession = '10000000-0000-4000-8000-000000000003';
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
  const args = run.mock.calls[0]?.[1] as string[];
  expect(args[args.indexOf('--title') + 1]).toBe('Synthetic task');
  expect(run.mock.calls[0]?.[1]).toContain('synthetic-model');
  expect(run.mock.calls[0]?.[1]).toContain('high');
  expect((await createProviderChat(config, request, run)).reused).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(await readCreatedChats(config))).not.toContain(
    'PRIVATE',
  );
  expect(await readdir(path.join(config.dataDir, 'launch-input'))).toEqual([]);
});

it.runIf(process.platform === 'win32')(
  'starts and records a chat in a listed folder under the spelling it has on disk',
  async () => {
    const folder = path.join(await realpath(config.dataDir), 'Mixed Case');
    await mkdir(folder);
    run.mockResolvedValue(
      JSON.stringify({ threadId: '10000000-0000-4000-8000-000000000001' }),
    );
    await createProviderChat(
      config,
      { ...request, folder: normalizePath(folder)! },
      run,
    );
    const args = run.mock.calls[0]?.[1] as string[];
    expect(args[args.indexOf('--folder') + 1]).toBe(folder);
    expect(run.mock.calls[0]?.[2]).toBe(folder);
    expect(await readCreatedChats(config)).toMatchObject([{ folder }]);
  },
);

it('refuses a folder that does not exist before anything is recorded', async () => {
  await expect(
    createProviderChat(
      config,
      { ...request, folder: path.join(config.dataDir, 'missing') },
      run,
    ),
  ).rejects.toThrow(Refused);
  expect(run).not.toHaveBeenCalled();
  expect(await readdir(config.dataDir)).toEqual([]);
});

it.each([
  ['claude', 'skillsRoot'],
  ['codex', 'skillsRoot'],
  ['gemini', 'geminiCommand'],
] as const)(
  'refuses to start %s without %s, says so and records nothing',
  async (provider, setting) => {
    const start = createProviderChat(
      { ...config, [setting]: undefined },
      { ...request, provider },
      run,
    );
    await expect(start).rejects.toThrow(Refused);
    await expect(start).rejects.toThrow(
      `${setting} saknas i konfigurationen. Ingen chatt startades.`,
    );
    expect(run).not.toHaveBeenCalled();
    expect(await readdir(config.dataDir)).toEqual([]);
  },
);

it.each([
  [true, 'on', 'applied', undefined],
  [false, 'off', 'not-applied', 'Codex använde inte chattens Daybreak-val.'],
  [undefined, undefined, undefined, undefined],
])(
  'names a Codex chat from its first message and keeps the Daybreak choice %s',
  async (daybreak, argument, outcome, note) => {
    run.mockResolvedValue(
      JSON.stringify({
        threadId: '10000000-0000-4000-8000-000000000001',
        daybreak: outcome,
      }),
    );
    const result = await createProviderChat(
      config,
      {
        ...request,
        title: undefined,
        prompt: 'Synthetic\nfirst message',
        daybreak,
      },
      run,
    );
    const args = run.mock.calls[0]?.[1] as string[];
    expect(args[args.indexOf('--title') + 1]).toBe('Synthetic first message');
    expect(args[args.indexOf('--daybreak') + 1]).toBe(argument ?? args[0]);
    expect(result).toMatchObject({ state: 'created' });
    expect(result.daybreak).toBe(daybreak);
    expect(result.note).toBe(note);
  },
);

it.each([
  { promptDelivered: false, state: 'running' },
  { promptDelivered: true, state: 'verification_failed' },
])(
  'retains an unconfirmed Codex thread without retrying (%j)',
  async (receipt) => {
    const threadId = '10000000-0000-4000-8000-000000000001';
    run.mockRejectedValue(
      Object.assign(new Error('Synthetic nonzero exit'), {
        stdout: JSON.stringify({ threadId, ...receipt }),
      }),
    );
    const outcome = await createProviderChat(config, request, run);
    expect(outcome).toMatchObject({
      state: 'indeterminate',
      chat: { nativeId: threadId },
    });
    expect(await createProviderChat(config, request, run)).toMatchObject({
      state: 'indeterminate',
      reused: true,
    });
    expect(run).toHaveBeenCalledTimes(1);
  },
);

it('registers a live Claude chat from the session launcher and resumes Gemini through its CLI', async () => {
  run.mockResolvedValue(
    JSON.stringify({
      working: true,
      sessionId: claudeSession,
      transcriptPermissionMode: 'acceptEdits',
      requestedPermissionMode: 'default',
      reply: 'PRIVATE SYNTHETIC ANSWER',
    }),
  );
  const claude = await createProviderChat(
    config,
    { ...request, provider: 'claude' },
    run,
  );
  expect(claude).toMatchObject({
    state: 'created',
    permissionMode: 'acceptEdits',
    chat: {
      key: `claude-cli:${claudeSession}`,
      source: 'claude-cli',
      nativeId: claudeSession,
      href: null,
    },
  });
  expect(run.mock.calls[0]?.[0]).toBe('powershell.exe');
  const args = run.mock.calls[0]?.[1] as string[];
  expect(args[args.indexOf('-TaskKey') + 1]).toBe(request.requestId);
  expect(args).toContain('-FromCommandCentral');
  expect(args).not.toContain('-PermissionMode');
  expect(JSON.stringify(await readCreatedChats(config))).not.toContain(
    'PRIVATE',
  );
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

it.each([
  [
    'working but unconfirmed on a surface',
    { working: true, sessionId: claudeSession },
    'created',
    true,
  ],
  [
    'whose first answer was not seen in time',
    { working: false, sessionId: claudeSession, launcherExitCode: 5 },
    'indeterminate',
    true,
  ],
  [
    'stopped before its assignment',
    { working: false, sessionId: claudeSession, launcherExitCode: 3 },
    'indeterminate',
    false,
  ],
  ['without a session id', { working: true }, 'indeterminate', false],
  ['without a receipt', '', 'indeterminate', false],
] as const)(
  'a launcher that exits non-zero with a chat %s is recorded from its receipt, once',
  async (_name, receipt, state, listed) => {
    run.mockRejectedValue(
      Object.assign(new Error('Synthetic exit'), {
        stdout: receipt && JSON.stringify(receipt),
      }),
    );
    const claude = { ...request, provider: 'claude' as const };
    const record = await createProviderChat(config, claude, run);
    expect(record.state).toBe(state);
    expect(record.chat?.key).toBe(
      listed ? `claude-cli:${claudeSession}` : undefined,
    );
    expect(await createProviderChat(config, claude, run)).toMatchObject({
      state,
      reused: true,
    });
    expect(run).toHaveBeenCalledTimes(1);
  },
);

it('still reads a creation record that names a Claude Desktop session', async () => {
  const record = {
    requestId: request.requestId,
    state: 'created',
    chat: {
      key: 'claude:local_synthetic-launch',
      source: 'claude',
      nativeId: 'local_synthetic-launch',
      title: 'Synthetic task',
      project: 'example',
      status: 'unknown',
      touchedAtMs: 1000,
      href: 'claude://resume?session=synthetic-launch',
    },
    folder: request.folder,
  };
  await writeFile(
    path.join(config.dataDir, `launch-${request.requestId}.json`),
    JSON.stringify(record),
  );
  expect(await readCreatedChats(config)).toEqual([record]);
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

it('leaves the name of an untitled Claude chat to its launcher', async () => {
  run.mockResolvedValue(
    JSON.stringify({ working: true, sessionId: claudeSession }),
  );
  await createProviderChat(
    config,
    { ...request, provider: 'claude', title: undefined },
    run,
  );
  expect(run.mock.calls[0]?.[1]).not.toContain('-Name');
});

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
