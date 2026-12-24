import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CentralConfig } from './config';
import {
  readFamilies,
  changeFamilies,
  readFamilyPreferences,
} from './families';
import { Refused } from './refused';

let config: CentralConfig;
const first = 'codex:10000000-0000-4000-8000-000000000001';
const second = 'claude:local_synthetic';
const third = 'gemini:10000000-0000-4000-8000-000000000003';
beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-family-test-'));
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
  expect(path.dirname(config.dataDir)).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(config.dataDir)).toMatch(/^central-family-test-/);
  await rm(config.dataDir, { recursive: true, force: true });
});

it('imports a disjoint partition once, preserving legacy files and manual moves after restart', async () => {
  const legacy = JSON.stringify([
    { id: 'personal:one', name: 'First', chatKeys: [first, second] },
  ]);
  await writeFile(path.join(config.dataDir, 'groups.json'), legacy);
  const discovered = [
    { id: 'related:two', name: 'Native family', chatKeys: [second, third] },
  ];
  const groups = await readFamilies(config, discovered);
  expect(groups[1]?.chatKeys).toEqual([third]);
  await changeFamilies(config, {
    action: 'move-chats',
    groupId: 'related:two',
    chatKeys: [first],
  });
  const after = await readFamilies(config, discovered);
  expect(after[0]?.chatKeys).toEqual([second]);
  expect(after[1]?.chatKeys).toEqual([third, first]);
  expect(await readFile(path.join(config.dataDir, 'groups.json'), 'utf8')).toBe(
    legacy,
  );
});

it('moves on create and replacement, then merges every member into one destination', async () => {
  let groups = await readFamilies(config, []);
  for (const group of [
    { id: 'one', name: 'First', chatKeys: [first, second] },
    { id: 'two', name: 'Second', chatKeys: [second, third] },
  ]) {
    await changeFamilies(config, { action: 'save-group', group });
    groups = await readFamilies(config, []);
  }
  expect(groups.find((group) => group.id === 'one')?.chatKeys).toEqual([first]);
  await changeFamilies(config, {
    action: 'merge-groups',
    ids: ['one', 'two'],
    targetId: 'one',
    name: 'Merged',
  });
  groups = await readFamilies(config, []);
  expect(groups).toEqual([
    { id: 'one', name: 'Merged', chatKeys: [first, second, third] },
  ]);
  await changeFamilies(config, {
    action: 'move-chats',
    groupId: null,
    chatKeys: [second],
  });
  groups = await readFamilies(config, []);
  expect(groups[0]?.chatKeys).toEqual([first, third]);
  await changeFamilies(config, { action: 'delete-group', id: 'one' });
  expect(
    await readFamilies(config, [
      { id: 'one', name: 'Native', chatKeys: [first, third] },
    ]),
  ).toEqual([]);
});

it('refuses to merge or reorder families of which one is gone, and says so', async () => {
  const saved = await readFamilies(config, [
    { id: 'one', name: 'First', chatKeys: [first] },
    { id: 'two', name: 'Second', chatKeys: [second] },
  ]);
  const ids = ['one', 'two', 'gone'];
  const merge = changeFamilies(config, {
    action: 'merge-groups',
    ids,
    targetId: 'one',
  });
  await expect(merge).rejects.toThrow(Refused);
  await expect(merge).rejects.toThrow(
    'Familjen finns inte längre. Läs om listan och försök igen.',
  );
  const reorder = changeFamilies(config, { action: 'reorder-families', ids });
  await expect(reorder).rejects.toThrow(Refused);
  await expect(reorder).rejects.toThrow('Familjerna har ändrats');
  expect(await readFamilies(config, [])).toEqual(saved);
});

it('rejects corrupt partitions without replacing saved data', async () => {
  const groups = await readFamilies(config, [
    { id: 'one', name: 'First', chatKeys: [first] },
  ]);
  const file = path.join(config.dataDir, 'families.json');
  const corrupt = JSON.stringify({
    version: 1,
    groups: [...groups, { id: 'two', name: 'Second', chatKeys: [first] }],
  });
  await writeFile(file, corrupt);
  await expect(readFamilies(config, [])).rejects.toThrow('preserved');
  expect(await readFile(file, 'utf8')).toBe(corrupt);
});

it('persists pins and ordering across reads, renames and membership edits', async () => {
  let groups = await readFamilies(config, [
    { id: 'one', name: 'Zulu', chatKeys: [first] },
    { id: 'two', name: 'Alpha', chatKeys: [second] },
  ]);
  await changeFamilies(config, {
    action: 'pin-group',
    id: 'one',
    pinned: true,
  });
  groups = await readFamilies(config, []);
  await changeFamilies(config, {
    action: 'sort-families',
    sort: { by: 'name', direction: 'desc' },
  });
  await changeFamilies(config, {
    action: 'save-group',
    group: { id: 'one', name: 'Renamed', chatKeys: [first, third] },
  });
  groups = await readFamilies(config, []);
  expect(groups[0]?.pinned).toBe(true);
  expect((await readFamilyPreferences(config)).sort).toEqual({
    by: 'name',
    direction: 'desc',
  });
  await changeFamilies(config, {
    action: 'reorder-families',
    ids: ['two', 'one'],
  });
  expect((await readFamilies(config, [])).map((group) => group.id)).toEqual([
    'two',
    'one',
  ]);
  expect((await readFamilyPreferences(config)).sort).toEqual({
    by: 'manual',
    direction: 'asc',
  });
  expect(
    (await readFamilies(config, [])).flatMap((group) => group.chatKeys).sort(),
  ).toEqual([first, second, third].sort());
});

it('patches shared dashboard preferences without resetting membership, sort or other clients preferences', async () => {
  await readFamilies(config, [
    { id: 'one', name: 'Example', chatKeys: [first] },
  ]);
  await changeFamilies(config, {
    action: 'set-dashboard-layout',
    layout: { familiesWidth: 350, wrapTitles: true },
  });
  await changeFamilies(config, {
    action: 'set-dashboard-layout',
    layout: { composerWidth: 390 },
  });
  await changeFamilies(config, {
    action: 'rename-group',
    id: 'one',
    name: 'Renamed',
  });
  const preferences = await readFamilyPreferences(config);
  expect(preferences.layout).toEqual({
    familiesWidth: 350,
    composerWidth: 390,
    wrapTitles: true,
    searchMessages: false,
  });
  await changeFamilies(config, {
    action: 'set-dashboard-layout',
    layout: { searchMessages: true },
  });
  await changeFamilies(config, {
    action: 'set-dashboard-layout',
    layout: { wrapTitles: false },
  });
  expect((await readFamilyPreferences(config)).layout).toMatchObject({
    wrapTitles: false,
    searchMessages: true,
  });
  expect((await readFamilies(config, []))[0]?.chatKeys).toEqual([first]);
});

it('preserves exact partial and empty selections through family and layout changes', async () => {
  await readFamilies(config, [
    { id: 'one', name: 'Example', chatKeys: [first, second] },
  ]);
  await changeFamilies(config, {
    action: 'set-family-selection',
    scope: '["one"]',
    chatKeys: [first, first],
  });
  await changeFamilies(config, {
    action: 'set-dashboard-layout',
    layout: { wrapTitles: true },
  });
  expect((await readFamilyPreferences(config)).selections['["one"]']).toEqual([
    first,
  ]);
  await changeFamilies(config, {
    action: 'set-family-selection',
    scope: '["one"]',
    chatKeys: [],
  });
  await changeFamilies(config, {
    action: 'rename-group',
    id: 'one',
    name: 'Renamed',
  });
  expect((await readFamilyPreferences(config)).selections['["one"]']).toEqual(
    [],
  );
  expect((await readFamilies(config, []))[0]?.chatKeys).toEqual([
    first,
    second,
  ]);
});

it('deletes several families in one write and leaves their chats unassigned', async () => {
  await readFamilies(config, [
    { id: 'one', name: 'One', chatKeys: [first] },
    { id: 'two', name: 'Two', chatKeys: [second] },
    { id: 'three', name: 'Three', chatKeys: [third] },
  ]);
  await changeFamilies(config, {
    action: 'delete-groups',
    ids: ['one', 'three'],
  });
  const groups = await readFamilies(config, []);
  expect(groups.map((group) => group.id)).toEqual(['two']);
  expect(groups[0]?.chatKeys).toEqual([second]);
});

it('sanitizes legacy selections on read and enforces current membership on selection writes and moves', async () => {
  await readFamilies(config, [
    { id: 'one', name: 'One', chatKeys: [first, second] },
    { id: 'two', name: 'Two', chatKeys: [third] },
  ]);
  const file = path.join(config.dataDir, 'families.json');
  const original: unknown = JSON.parse(await readFile(file, 'utf8'));
  const legacy = {
    ...(original as Record<string, unknown>),
    selections: { '["one"]': [first, second, third], '["two"]': [first] },
  };
  await writeFile(file, JSON.stringify(legacy));
  expect((await readFamilyPreferences(config)).selections).toEqual({
    '["one"]': [first, second],
    '["two"]': [],
  });
  await changeFamilies(config, {
    action: 'set-family-selection',
    scope: '["one"]',
    chatKeys: [first, second, third, first],
  });
  expect((await readFamilyPreferences(config)).selections['["one"]']).toEqual([
    first,
    second,
  ]);
  await changeFamilies(config, {
    action: 'move-chats',
    groupId: 'two',
    chatKeys: [first],
  });
  expect((await readFamilyPreferences(config)).selections).toEqual({
    '["one"]': [second],
    '["two"]': [],
  });
  const persisted = JSON.parse(await readFile(file, 'utf8')) as {
    selections: Record<string, string[]>;
  };
  expect(persisted.selections['["one"]']).toEqual([second]);
  expect(persisted.selections['["two"]']).toEqual([]);
});
