import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CentralConfig } from './config';
import { changeFamilies, readFamilies } from './families';
import { readFamilyHistory, parseFamilyOrigin } from './familyHistory';

let config: CentralConfig;
const first = 'codex:90000000-0000-4000-8000-000000000001';
const second = 'claude:local_synthetic-history';
beforeEach(async () => {
  const dataDir = await mkdtemp(
    path.join(os.tmpdir(), 'central-history-test-'),
  );
  config = {
    dataDir,
    orderRegisterDir: dataDir,
    codexHome: dataDir,
    claudeSessionRoots: [dataDir],
    claudeTranscriptRoot: dataDir,
    relations: [],
  };
  await readFamilies(config, [
    { id: 'one', name: 'First family', chatKeys: [first] },
    { id: 'two', name: 'Second family', chatKeys: [second] },
  ]);
});
afterEach(async () => {
  expect(path.dirname(config.dataDir)).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(config.dataDir)).toMatch(/^central-history-test-/);
  await rm(config.dataDir, { recursive: true, force: true });
});

it('records users, agents, drag moves, names and releases, but not reads, pins or checkbox changes', async () => {
  expect((await readFamilyHistory(config))?.events).toEqual([]);
  await changeFamilies(
    config,
    { action: 'move-chats', groupId: 'two', chatKeys: [first] },
    { client: 'dashboard', trigger: 'drag-drop' },
  );
  const move = (await readFamilyHistory(config))!.events[0]!;
  expect(move).toMatchObject({
    chatKey: first,
    actor: 'user',
    client: 'dashboard',
    trigger: 'drag-drop',
    action: 'move-chats',
    from: { id: 'one' },
    to: { id: 'two' },
  });
  await changeFamilies(config, {
    action: 'pin-group',
    id: 'two',
    pinned: true,
  });
  await changeFamilies(config, {
    action: 'set-family-selection',
    scope: '["two"]',
    chatKeys: [],
  });
  await readFamilies(config, []);
  expect((await readFamilyHistory(config))?.events).toHaveLength(1);
  await changeFamilies(
    config,
    { action: 'rename-group', id: 'two', name: 'Renamed' },
    { client: 'claude-panel', trigger: 'command' },
  );
  const renamed = (await readFamilyHistory(config))!.events.slice(1);
  expect(renamed).toHaveLength(2);
  expect(
    renamed.every(
      (change) =>
        change.from?.id === change.to?.id && change.to?.name === 'Renamed',
    ),
  ).toBe(true);
  await changeFamilies(
    config,
    { action: 'move-chats', groupId: null, chatKeys: [first] },
    { client: 'agent', trigger: 'command' },
  );
  expect((await readFamilyHistory(config))!.events.at(-1)).toMatchObject({
    chatKey: first,
    actor: 'agent',
    from: { id: 'two' },
    to: null,
  });
});

it('detects edits outside the server with unknown attribution and preserves them through later commands', async () => {
  const file = path.join(config.dataDir, 'families.json');
  const store = JSON.parse(await readFile(file, 'utf8')) as {
    groups: { name: string }[];
  };
  store.groups[0]!.name = 'Externally renamed';
  await writeFile(file, JSON.stringify(store));
  await changeFamilies(
    config,
    { action: 'move-chats', groupId: 'one', chatKeys: [second] },
    { client: 'dashboard', trigger: 'command' },
  );
  const events = (await readFamilyHistory(config))!.events;
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({
    action: 'external-change',
    actor: 'unknown',
    chatKey: first,
  });
  expect(events[1]).toMatchObject({
    action: 'move-chats',
    actor: 'user',
    chatKey: second,
  });
  await readFamilies(config, []);
  expect((await readFamilyHistory(config))!.events).toEqual(events);
});

it('records merges and full membership replacement, and never recreates a released member on refresh', async () => {
  await changeFamilies(
    config,
    { action: 'merge-groups', ids: ['one', 'two'], targetId: 'one' },
    { client: 'agent', trigger: 'command' },
  );
  await changeFamilies(
    config,
    {
      action: 'save-group',
      group: { id: 'one', name: 'First family', chatKeys: [second] },
    },
    { client: 'cli', trigger: 'command' },
  );
  const history = (await readFamilyHistory(config))!.events;
  expect(history).toHaveLength(2);
  expect(history[0]).toMatchObject({
    action: 'merge-groups',
    chatKey: second,
    actor: 'agent',
  });
  expect(history[1]).toMatchObject({
    action: 'save-group',
    chatKey: first,
    to: null,
    actor: 'unknown',
  });
  expect(
    (
      await readFamilies(config, [
        { id: 'native', name: 'Discovered', chatKeys: [first] },
      ])
    )[0]?.chatKeys,
  ).toEqual([second]);
});

it('preserves malformed history and refuses to mutate the family partition', async () => {
  const historyFile = path.join(config.dataDir, 'family-history.json');
  const familyFile = path.join(config.dataDir, 'families.json');
  const families = await readFile(familyFile, 'utf8');
  await writeFile(historyFile, 'broken-json');
  await expect(
    changeFamilies(config, { action: 'delete-group', id: 'one' }),
  ).rejects.toThrow();
  expect(await readFile(historyFile, 'utf8')).toBe('broken-json');
  expect(await readFile(familyFile, 'utf8')).toBe(families);
});

it('retains only recognized interface and trigger claims', () => {
  expect(parseFamilyOrigin('agent', 'drag-drop')).toEqual({
    client: 'agent',
    trigger: 'drag-drop',
  });
  expect(parseFamilyOrigin('invented', ['command'])).toEqual({
    client: 'unknown',
    trigger: 'command',
  });
});
