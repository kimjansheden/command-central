import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Chat } from '../types';
import type { ConversationPage } from '../chat-core/shared/contracts';
import { loadCentralConfig, type CentralConfig } from './config';
import { fuseRankings } from './chatSearch';
import { chunkMessages } from './semanticChunks';
import {
  forgetSemanticChats,
  SETTLE_MS,
  scheduleSemanticIndex,
  semanticIndexFile,
  semanticMatches,
  semanticStatus,
} from './semanticSearch';
import { idleReleased, type Embed } from './textEmbedder';

const NOW = 10 * SETTLE_MS;
let root: string;
let config: CentralConfig;

/** Deterministic bag-of-words vectors: shared words mean similar meaning. */
const embed = vi.fn<Embed>((texts) =>
  Promise.resolve(
    texts.map((text) => {
      const vector = new Float32Array(384);
      for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
        let hash = 0;
        for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 384;
        vector[hash]! += 1;
      }
      const norm = Math.hypot(...vector) || 1;
      return vector.map((value) => value / norm);
    }),
  ),
);
const chat = (id: number, touchedAtMs = 0): Chat => ({
  key: `codex:10000000-0000-4000-8000-00000000000${id}`,
  source: 'codex',
  nativeId: `10000000-0000-4000-8000-00000000000${id}`,
  title: `Synthetic ${id}`,
  project: 'Example',
  status: 'idle',
  touchedAtMs,
  href: null,
});
const page = (texts: string[]): ConversationPage => ({
  items: texts.map((text, index) => ({
    id: String(index),
    kind: 'assistant',
    text,
    atMs: 1,
  })),
  results: [],
  before: null,
  after: null,
  running: false,
  delta: false,
});
const settled = async () =>
  expect.poll(() => semanticStatus(config).pending).toBe(false);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'central-semantic-'));
  config = {
    dataDir: path.join(root, 'synced'),
    orderRegisterDir: path.join(root, 'synced'),
    codexHome: root,
    claudeSessionRoots: [root],
    claudeTranscriptRoot: root,
    relations: [],
    semanticSearch: { indexDir: path.join(root, 'local') },
  };
  embed.mockClear();
});
afterEach(async () => {
  await settled();
  await rm(root, { recursive: true, force: true });
});

it('packs short messages together and windows long ones with overlap', () => {
  const long = 'word '.repeat(600).trim();
  const chunks = chunkMessages(['first', 'second', long, 'last']);
  expect(chunks[0]).toBe('first\n\nsecond');
  expect(chunks.at(-1)).toBe('last');
  expect(chunks.slice(1, -1).every((chunk) => chunk.length <= 1200)).toBe(true);
  expect(chunks.slice(1, -1).join(' ').length).toBeGreaterThan(long.length);
});

it('changes only the last chunks when messages are appended', () => {
  const messages = Array.from({ length: 40 }, (_, index) =>
    `message ${index} `.repeat(20),
  );
  const before = chunkMessages(messages);
  const after = chunkMessages([...messages, 'a new reply']);
  expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
});

it('ranks chats found by both lists first and marks semantic-only hits', () => {
  const fused = fuseRankings(
    [
      { key: 'a', snippet: 'literal a' },
      { key: 'b', snippet: 'literal b' },
    ],
    [
      { key: 'b', snippet: 'semantic b' },
      { key: 'c', snippet: 'semantic c' },
    ],
  );
  expect(fused).toEqual([
    { key: 'b', snippet: 'literal b' },
    { key: 'a', snippet: 'literal a' },
    { key: 'c', snippet: 'semantic c', semantic: true },
  ]);
});

it('keeps vectors in the machine-local folder and finds the closest settled chat', async () => {
  const texts: Record<string, string[]> = {
    [chat(1).key]: ['the server restarts after every web build'],
    [chat(2).key]: ['a recipe with eggs and flour'],
  };
  const read = vi.fn((key: string) => Promise.resolve(page(texts[key]!)));
  const active = chat(3, NOW - 1000);
  scheduleSemanticIndex(
    config,
    [chat(1), chat(2), active],
    read,
    embed,
    () => NOW,
  );
  await settled();
  expect(read).not.toHaveBeenCalledWith(active.key, expect.anything());
  expect(semanticIndexFile(config).startsWith(path.join(root, 'local'))).toBe(
    true,
  );
  const keys = new Set([chat(1).key, chat(2).key]);
  const matches = await semanticMatches(
    config,
    'why restart the server',
    keys,
    5,
    embed,
  );
  // The unrelated chat falls below the adaptive cutoff despite the limit of 5.
  expect(matches).toHaveLength(1);
  const [best] = matches;
  expect(best).toMatchObject({ key: chat(1).key });
  expect(best?.snippet).toContain('server restarts');
  const archived = await semanticMatches(
    config,
    'why restart the server',
    new Set([chat(2).key]),
    5,
    embed,
  );
  expect(archived.map((match) => match.key)).toEqual([chat(2).key]);
});

it('embeds only new chunks when a settled chat grows', async () => {
  const messages = Array.from({ length: 30 }, (_, index) =>
    `topic ${index} `.repeat(25),
  );
  let current = messages;
  const read = () => Promise.resolve(page(current));
  scheduleSemanticIndex(config, [chat(1, 1)], read, embed, () => NOW);
  await settled();
  const first = embed.mock.calls.flatMap(([texts]) => texts).length;
  embed.mockClear();
  current = [...messages, 'an appended answer about vectors'];
  scheduleSemanticIndex(config, [chat(1, 2)], read, embed, () => NOW);
  await settled();
  const second = embed.mock.calls.flatMap(([texts]) => texts).length;
  expect(first).toBeGreaterThan(5);
  expect(second).toBeLessThanOrEqual(2);
  const repeated = await semanticMatches(
    config,
    'vectors',
    new Set([chat(1).key]),
    1,
    embed,
  );
  expect(repeated[0]?.snippet).toContain('vectors');
});

it('reuses vectors for history shared by forked chats', async () => {
  const shared = ['a shared question about indexing', 'a shared answer'];
  scheduleSemanticIndex(
    config,
    [chat(1), chat(2)],
    () => Promise.resolve(page(shared)),
    embed,
    () => NOW,
  );
  await settled();
  expect(embed.mock.calls.flatMap(([texts]) => texts)).toHaveLength(1);
  const both = await semanticMatches(
    config,
    'indexing',
    new Set([chat(1).key, chat(2).key]),
    5,
    embed,
  );
  expect(both).toHaveLength(2);
});

it('forgets the vectors of an archived chat', async () => {
  scheduleSemanticIndex(
    config,
    [chat(1), chat(2)],
    () => Promise.resolve(page(['a question about indexing'])),
    embed,
    () => NOW,
  );
  await settled();
  forgetSemanticChats(config, [chat(1).key]);
  const matches = await semanticMatches(
    config,
    'indexing',
    new Set([chat(1).key, chat(2).key]),
    5,
    embed,
  );
  expect(matches.map((match) => match.key)).toEqual([chat(2).key]);
});

it('reports an unavailable model without failing the snapshot', async () => {
  const broken: Embed = () => Promise.reject(new Error('offline'));
  scheduleSemanticIndex(
    config,
    [chat(1), chat(2)],
    () => Promise.resolve(page(['text'])),
    broken,
    () => NOW,
  );
  await settled();
  expect(semanticStatus(config)).toMatchObject({
    unavailable: true,
    indexed: 0,
  });
});

it('rejects a semantic index inside the synchronized data directory', async () => {
  const dataDir = await mkdtemp(path.join(root, 'data-'));
  const file = path.join(root, 'config.json');
  const base = {
    codexHome: root,
    claudeSessionRoots: [root],
    claudeTranscriptRoot: root,
    dataDir,
    orderRegisterDir: dataDir,
  };
  await writeFile(
    file,
    JSON.stringify({
      ...base,
      semanticSearch: { indexDir: path.join(dataDir, 'vectors') },
    }),
  );
  await expect(loadCentralConfig(file)).rejects.toThrow();
  await writeFile(
    file,
    JSON.stringify({
      ...base,
      semanticSearch: { indexDir: path.join(root, 'local') },
    }),
  );
  await expect(loadCentralConfig(file)).resolves.toMatchObject({
    semanticSearch: { indexDir: path.join(root, 'local') },
  });
});

it('releases an idle embedder and starts it again on demand', async () => {
  vi.useFakeTimers();
  try {
    const dispose = vi.fn(() => Promise.resolve());
    const start = vi.fn(() => Promise.resolve({ embed, dispose }));
    const released = idleReleased(start, 1000);
    await released(['one']);
    await released(['two'], true);
    expect(start).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenLastCalledWith(['two'], true);
    await vi.advanceTimersByTimeAsync(1001);
    expect(dispose).toHaveBeenCalledTimes(1);
    await released(['three']);
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('embeds a polled query once while its first computation is running', async () => {
  scheduleSemanticIndex(
    config,
    [chat(1)],
    () => Promise.resolve(page(['a question about indexing'])),
    embed,
    () => NOW,
  );
  await settled();
  embed.mockClear();
  const keys = new Set([chat(1).key]);
  const [first, second] = await Promise.all([
    semanticMatches(config, 'indexing', keys, 1, embed),
    semanticMatches(config, 'indexing', keys, 1, embed),
  ]);
  expect(embed).toHaveBeenCalledTimes(1);
  expect(second).toEqual(first);
});
