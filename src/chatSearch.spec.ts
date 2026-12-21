import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig } from './config';
import type { Chat } from '../types';
import type { ConversationPage } from '../chat-core/shared/contracts';
import { scheduleSearchIndex, searchChats } from './chatSearch';

// Only tests that configure semantic search reach these; the rest search literally.
const semantic = vi.hoisted(() => ({ matches: vi.fn() }));
vi.mock('./semanticSearch', () => ({
  semanticMatches: semantic.matches,
  semanticStatus: () => ({
    total: 1,
    indexed: 1,
    pending: false,
    failed: 0,
    unavailable: false,
  }),
  scheduleSemanticIndex: vi.fn(),
  forgetSemanticChats: vi.fn(),
}));

let config: CentralConfig;
const chat: Chat = {
  key: 'codex:10000000-0000-4000-8000-000000000001',
  source: 'codex',
  nativeId: '10000000-0000-4000-8000-000000000001',
  title: 'Synthetic title',
  project: 'Example',
  status: 'idle',
  touchedAtMs: 1,
  href: null,
};
const page = (
  text: string,
  before: string | null = null,
): ConversationPage => ({
  items: [{ id: text, kind: 'assistant', text, atMs: 1 }],
  results: [],
  before,
  after: null,
  running: false,
  delta: false,
});
beforeEach(async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'central-search-'));
  config = {
    dataDir,
    orderRegisterDir: dataDir,
    codexHome: dataDir,
    claudeSessionRoots: [dataDir],
    claudeTranscriptRoot: dataDir,
    relations: [],
  };
});
afterEach(async () => {
  await expect
    .poll(async () => (await searchChats(config, 'test')).pending)
    .toBe(false);
  await rm(config.dataDir, { recursive: true, force: true });
});

it('removes an archived chat from search immediately, including retained unavailable-source entries', async () => {
  const read = vi.fn(() =>
    Promise.resolve(page('Invented searchable content')),
  );
  scheduleSearchIndex(config, [chat], read);
  await expect
    .poll(async () => (await searchChats(config, 'Invented')).pending)
    .toBe(false);
  expect((await searchChats(config, 'Invented')).matches).toHaveLength(1);
  scheduleSearchIndex(config, [{ ...chat, archived: true }], read, ['codex']);
  expect((await searchChats(config, 'Invented')).matches).toHaveLength(0);
  expect((await searchChats(config, 'Invented')).total).toBe(0);
  await expect
    .poll(async () => (await searchChats(config, 'Invented')).pending)
    .toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
});

it('searches literal Unicode substrings across all pages and providers, including short and punctuation terms', async () => {
  const read = vi.fn((_key: string, cursor: { before?: string }) =>
    Promise.resolve(
      cursor.before
        ? page('Äldre ＳＴＡＲＬＩＧＨＴ C++ å ö')
        : page('Newest deployment', 'o1'),
    ),
  );
  const chats = [
    chat,
    { ...chat, key: 'claude:local_example', source: 'claude' as const },
    {
      ...chat,
      key: 'gemini:10000000-0000-4000-8000-000000000003',
      source: 'gemini' as const,
    },
  ];
  scheduleSearchIndex(config, chats, read);
  await expect
    .poll(async () => (await searchChats(config, 'test')).pending)
    .toBe(false);
  for (const query of [
    'starlight deployment',
    'ARLI',
    'c++',
    'å ö',
    'ÄLDRE newest',
    'synthetic starlight',
  ])
    expect((await searchChats(config, query)).matches).toHaveLength(3);
  for (const query of ['" OR *', '%_', 'missing', '   '])
    expect((await searchChats(config, query)).matches).toHaveLength(0);
  expect(read).toHaveBeenCalledTimes(6);
  scheduleSearchIndex(config, chats, read);
  await expect
    .poll(async () => (await searchChats(config, 'test')).pending)
    .toBe(false);
  expect(read).toHaveBeenCalledTimes(6);
});

it('keeps previous content on a failed refresh and replaces it when a changed chat can be read', async () => {
  const read = vi.fn(() => Promise.resolve(page('original body')));
  scheduleSearchIndex(config, [chat], read);
  await expect
    .poll(async () => (await searchChats(config, 'body')).pending)
    .toBe(false);
  read.mockRejectedValueOnce(new Error('Synthetic unavailable source'));
  const changed = { ...chat, touchedAtMs: 2 };
  scheduleSearchIndex(config, [changed], read);
  await expect
    .poll(async () => (await searchChats(config, 'body')).pending)
    .toBe(false);
  expect(await searchChats(config, 'original')).toMatchObject({
    failed: 1,
    matches: [{ key: chat.key }],
  });
  read.mockResolvedValue(page('replacement body'));
  scheduleSearchIndex(config, [changed], read);
  await expect
    .poll(async () => (await searchChats(config, 'body')).pending)
    .toBe(false);
  expect((await searchChats(config, 'original')).matches).toHaveLength(0);
  expect((await searchChats(config, 'replacement')).matches).toHaveLength(1);
});

it('returns literal hits at once while semantic hits are still being computed', async () => {
  const semanticConfig = { ...config, semanticSearch: {} };
  scheduleSearchIndex(semanticConfig, [chat], () =>
    Promise.resolve(page('a literal thread')),
  );
  await expect
    .poll(async () => (await searchChats(config, 'thread')).pending)
    .toBe(false);
  semantic.matches.mockReturnValueOnce(new Promise(() => {}));
  const waiting = await searchChats(semanticConfig, 'thread', 10);
  expect(waiting.matches).toEqual([expect.objectContaining({ key: chat.key })]);
  expect(waiting.semantic?.querying).toBe(true);
  semantic.matches.mockResolvedValueOnce([
    { key: 'codex:similar', snippet: 'similar', score: 1 },
  ]);
  const fused = await searchChats(semanticConfig, 'thread', 10);
  expect(fused.semantic?.querying).toBeUndefined();
  expect(fused.matches.map((match) => match.key)).toEqual([
    chat.key,
    'codex:similar',
  ]);
});
