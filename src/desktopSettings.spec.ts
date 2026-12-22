import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readChatSettings, type StoredChatSettings } from './chatSettings';
import type { CentralConfig } from './config';
import {
  applyDesktopSettings,
  DESKTOP_SETTINGS_REASONS,
} from './desktopSettings';

vi.mock('./chatSettings', () => ({ readChatSettings: vi.fn() }));

// Invented ids and models; no request leaves the test.
const OPERATOR = '20000000-0000-4000-8000-00000000000a';
const SESSION = '20000000-0000-4000-8000-00000000000b';
const CHAT = `claude:local_${SESSION}`;

let root: string;
let config: CentralConfig;
let stored: StoredChatSettings;

beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(path.join(os.tmpdir(), 'central-desktop-settings-'));
  config = {
    dataDir: root,
    orderRegisterDir: root,
    codexHome: root,
    claudeSessionRoots: [root],
    claudeTranscriptRoot: root,
    relations: [],
    skillsRoot: root,
    desktopOperatorFile: path.join(root, 'operator.json'),
  };
  await writeFile(
    config.desktopOperatorFile!,
    JSON.stringify({ sessionId: OPERATOR }),
  );
  stored = { model: 'synthetic-large', effort: 'high' };
  vi.mocked(readChatSettings).mockImplementation(() => Promise.resolve(stored));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Answers the request with `status`; Desktop then holds `after`, when given. */
function desktop(after?: StoredChatSettings, status = 'delivered') {
  return vi.fn((argv: string[], timeout?: number) => {
    void argv;
    void timeout;
    if (after) stored = after;
    return Promise.resolve(JSON.stringify({ status }));
  });
}
const wait = { waitMs: 40, pollMs: 5 };

it('asks the operator chat for the chosen values and confirms them in the session record', async () => {
  const run = desktop({ model: 'synthetic-small', effort: 'low' });
  expect(
    await applyDesktopSettings(
      config,
      CHAT,
      { model: 'synthetic-small', effort: 'low' },
      { run },
    ),
  ).toBeNull();
  expect(run).toHaveBeenCalledExactlyOnceWith(
    [
      process.execPath,
      path.join(
        root,
        'claude-desktop-session-launcher/scripts/request_desktop_settings.mjs',
      ),
      '--operator',
      OPERATOR,
      '--session',
      SESSION,
      '--model',
      'synthetic-small',
      '--effort',
      'low',
      '--timeout',
      '30',
    ],
    60000,
  );
});

it('asks for nothing when the session record already holds the values', async () => {
  const run = desktop();
  expect(
    await applyDesktopSettings(config, CHAT, { effort: 'high' }, { run }),
  ).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it('requires every chosen value before it confirms, and reports values that never arrive', async () => {
  const run = desktop({ model: 'synthetic-small', effort: 'high' });
  expect(
    await applyDesktopSettings(
      config,
      CHAT,
      { model: 'synthetic-small', effort: 'low' },
      { run, ...wait },
    ),
  ).toBe(DESKTOP_SETTINGS_REASONS.notApplied);
});

it('waits for values that arrive after the request, past an unreadable record', async () => {
  const run = desktop();
  vi.mocked(readChatSettings)
    .mockResolvedValueOnce(stored)
    .mockRejectedValueOnce(new Error('Synthetic partial write'))
    .mockResolvedValueOnce(stored)
    .mockResolvedValue({ model: 'synthetic-large', effort: 'low' });
  expect(
    await applyDesktopSettings(
      config,
      CHAT,
      { effort: 'low' },
      { run, waitMs: 5000, pollMs: 1 },
    ),
  ).toBeNull();
});

it('counts the request itself into the wait, so the switch has one time limit', async () => {
  const run = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return JSON.stringify({ status: 'pending' });
  });
  const reads = vi.mocked(readChatSettings);
  expect(
    await applyDesktopSettings(
      config,
      CHAT,
      { effort: 'low' },
      { run, ...wait },
    ),
  ).toBe(DESKTOP_SETTINGS_REASONS.notApplied);
  // Once before the request and once after it, when the time was already used.
  expect(reads).toHaveBeenCalledTimes(2);
});

it('says why when the operator chat is not open or the request fails', async () => {
  const choice = { effort: 'low' };
  const closed = desktop(undefined, 'operator-not-loaded');
  expect(
    await applyDesktopSettings(config, CHAT, choice, { run: closed, ...wait }),
  ).toBe(DESKTOP_SETTINGS_REASONS.operatorNotLoaded);
  for (const run of [
    vi.fn().mockRejectedValue(new Error('Synthetic exit')),
    vi.fn().mockResolvedValue('not JSON'),
  ])
    expect(
      await applyDesktopSettings(config, CHAT, choice, { run, ...wait }),
    ).toBe(DESKTOP_SETTINGS_REASONS.requestFailed);
});

it('says why without asking when no operator chat or launcher is configured', async () => {
  const run = desktop();
  const choice = { effort: 'low' };
  expect(
    await applyDesktopSettings(
      { ...config, skillsRoot: undefined },
      CHAT,
      choice,
      { run },
    ),
  ).toBe(DESKTOP_SETTINGS_REASONS.noSkills);
  await writeFile(config.desktopOperatorFile!, '{"sessionId":"unusable"}');
  expect(await applyDesktopSettings(config, CHAT, choice, { run })).toBe(
    DESKTOP_SETTINGS_REASONS.noOperator,
  );
  await rm(config.desktopOperatorFile!);
  expect(await applyDesktopSettings(config, CHAT, choice, { run })).toBe(
    DESKTOP_SETTINGS_REASONS.noOperator,
  );
  expect(run).not.toHaveBeenCalled();
});
