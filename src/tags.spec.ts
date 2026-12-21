import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { changeTags, readTags } from './tags';
import { CentralRequestSchema } from './config';

let config: { dataDir: string };
const first = 'codex:70000000-0000-4000-8000-000000000001';
const second = 'claude:local_synthetic-tags';
beforeEach(async () => {
  config = {
    dataDir: await mkdtemp(path.join(os.tmpdir(), 'central-tags-test-')),
  };
});
afterEach(async () => {
  expect(path.dirname(config.dataDir)).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(config.dataDir)).toMatch(/^central-tags-test-/);
  await rm(config.dataDir, { recursive: true, force: true });
});
it('creates one shared catalog and idempotent many-to-many assignments without changing families', async () => {
  const families = '{"version":1,"groups":[]}';
  await writeFile(path.join(config.dataDir, 'families.json'), families);
  await changeTags(config, { action: 'create-tag', name: 'Media Studio' });
  await changeTags(config, {
    action: 'tag-chats',
    mode: 'add',
    chatKeys: [first, second, first],
    tags: ['media studio', 'Video'],
  });
  await changeTags(config, {
    action: 'tag-chats',
    mode: 'add',
    chatKeys: [first],
    tags: ['VIDEO'],
  });
  let store = await readTags(config);
  expect(store.tags).toEqual(['Media Studio', 'Video']);
  expect(store.chatTags[first]).toEqual(['media studio', 'video']);
  expect(store.chatTags[second]).toEqual(['media studio', 'video']);
  await changeTags(config, {
    action: 'tag-chats',
    mode: 'remove',
    chatKeys: [first],
    tags: ['VIDEO'],
  });
  store = await readTags(config);
  expect(store.chatTags[first]).toEqual(['media studio']);
  expect(store.tags).toEqual(['Media Studio', 'Video']);
  expect(
    await readFile(path.join(config.dataDir, 'families.json'), 'utf8'),
  ).toBe(families);
});
it('preserves corrupt tag storage and rejects malformed requests', async () => {
  const file = path.join(config.dataDir, 'tags.json');
  await writeFile(file, 'broken-json');
  await expect(
    changeTags(config, { action: 'create-tag', name: 'Example' }),
  ).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe('broken-json');
  expect(
    CentralRequestSchema.safeParse({ action: 'create-tag', name: '  ' })
      .success,
  ).toBe(false);
  expect(
    CentralRequestSchema.safeParse({
      action: 'tag-chats',
      mode: 'add',
      chatKeys: [],
      tags: ['Example'],
    }).success,
  ).toBe(false);
});

it('keeps Unicode tag identities that expand when lowercased readable after restart', async () => {
  const name = 'İ'.repeat(60);
  await changeTags(config, {
    action: 'tag-chats',
    mode: 'add',
    chatKeys: [first],
    tags: [name],
  });
  const stored = await readTags(config);
  expect(stored.tags).toEqual([name]);
  expect(stored.chatTags[first]?.[0]?.length).toBe(120);
});

it('shares tag colors across every assignment and retains them when new chats are tagged', async () => {
  await changeTags(config, {
    action: 'tag-chats',
    mode: 'add',
    chatKeys: [first],
    tags: ['Bug'],
  });
  await changeTags(config, {
    action: 'set-tag-color',
    name: 'BUG',
    color: '#E53935',
  });
  await changeTags(config, {
    action: 'tag-chats',
    mode: 'add',
    chatKeys: [second],
    tags: ['bug'],
  });
  expect((await readTags(config)).tagColors).toEqual({ bug: '#e53935' });
  expect((await readTags(config)).chatTags[second]).toEqual(['bug']);
  await expect(
    changeTags(config, {
      action: 'set-tag-color',
      name: 'Missing',
      color: '#ffffff',
    }),
  ).rejects.toThrow();
  expect(
    CentralRequestSchema.safeParse({
      action: 'set-tag-color',
      name: 'Bug',
      color: 'red; url(example)',
    }).success,
  ).toBe(false);
  await changeTags(config, {
    action: 'set-tag-color',
    name: 'Bug',
    color: null,
  });
  expect((await readTags(config)).tagColors).toEqual({});
});
