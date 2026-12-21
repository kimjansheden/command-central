import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { CentralConfig } from './config';
import type { Chat } from '../types';
import type { ConversationPage } from '../chat-core/shared/contracts';
import { orderInventory } from './orderOwners';
import { readCentralConversation } from './sources';
import { classifyOrders } from './orderClassifier';
import {
  classifierMessages,
  nextScanCursor,
  scanReadCursor,
  orderMessages,
  orderScanState,
  startOrderScan,
  pendingOrderChats,
  readAhead,
  readUnread,
  scanLeaseAlive,
} from './orderScanner';
import {
  withOrders,
  orderCursors,
  orderRows,
  orderSources,
} from './orderStore';
import { SourceMessage } from '../shared/orders';

vi.mock('./orderOwners', () => ({ orderInventory: vi.fn() }));
vi.mock('./sources', () => ({ readCentralConversation: vi.fn() }));
vi.mock('./orderClassifier', () => ({
  classifyOrders: vi.fn(),
  executeClassifier: vi.fn(),
}));
const directories: string[] = [];
it('reads fresh deltas during backfill without losing either cursor or its latest-page time anchor', () => {
  const prior = {
    before: 'older',
    after: 'latest',
    complete: false,
    checkedAtMs: 1,
    touchedAtMs: 10,
  };
  expect(scanReadCursor(prior, 20)).toEqual({ after: 'latest' });
  const delta = {
    items: [],
    results: [],
    before: null,
    after: 'newest',
    running: false,
    delta: true,
  };
  const next = nextScanCursor(delta, prior, 20);
  expect(next).toMatchObject({
    before: 'older',
    after: 'newest',
    complete: false,
    touchedAtMs: 20,
  });
  expect(scanReadCursor(next, 20)).toEqual({ before: 'older' });
  expect(
    nextScanCursor(
      { ...delta, delta: false, after: 'historical-marker' },
      next,
      20,
    ),
  ).toMatchObject({
    before: null,
    after: 'newest',
    complete: true,
    touchedAtMs: 20,
  });
});
it('prioritizes changed and recent chats while reserving historical progress', () => {
  const old = { ...chat, key: 'old', touchedAtMs: 1 };
  const fresh = { ...chat, key: 'fresh', touchedAtMs: 5000 };
  const changed = { ...chat, key: 'changed', touchedAtMs: 2000 };
  const cursors = new Map(
    [old, changed].map(
      (entry) =>
        [
          entry.key,
          {
            before: 'b',
            after: 'a',
            complete: false,
            checkedAtMs: 1,
            touchedAtMs: 1,
          },
        ] as const,
    ),
  );
  expect(
    pendingOrderChats([old, fresh, changed], cursors, 3).map(
      (entry) => entry.key,
    ),
  ).toEqual(['changed', 'fresh', 'old']);
  expect(
    pendingOrderChats([old, fresh, changed], cursors, 2).map(
      (entry) => entry.key,
    ),
  ).toEqual(['changed', 'old']);
  // A chat with a new message from a human goes first, the most recently active first.
  expect(
    pendingOrderChats(
      [old, fresh, changed],
      cursors,
      2,
      new Set(['fresh']),
    ).map((entry) => entry.key),
  ).toEqual(['fresh', 'old']);
  expect(
    pendingOrderChats(
      [old, fresh, changed],
      cursors,
      3,
      new Set(['changed', 'fresh']),
    ).map((entry) => entry.key),
  ).toEqual(['fresh', 'changed', 'old']);
});

it('reads ahead only unread chats, names those with a human message and keeps their pages', async () => {
  const unseen = { ...chat, key: 'unseen', touchedAtMs: 3000 };
  const changed = { ...chat, key: 'changed', touchedAtMs: 2000 };
  const agentOnly = { ...chat, key: 'agent-only', touchedAtMs: 1500 };
  const quiet = { ...chat, key: 'quiet', touchedAtMs: 1000 };
  const broken = { ...chat, key: 'broken', touchedAtMs: 500 };
  const known = {
    before: null,
    after: 'u1',
    complete: true,
    checkedAtMs: 1,
    touchedAtMs: 1,
  };
  const cursors = new Map([
    ['changed', known],
    ['agent-only', known],
    ['quiet', { ...known, touchedAtMs: 1000 }],
  ]);
  const page = (author: 'human' | 'agent') => ({
    items: [{ id: author, kind: 'user' as const, author, text: 'x', atMs: 1 }],
    results: [],
    before: null,
    after: 'u2',
    running: false,
    delta: true,
  });
  const reads: [string, unknown][] = [];
  const { human, pages } = await readAhead(
    [quiet, broken, agentOnly, changed, unseen],
    cursors,
    (entry, cursor) => {
      reads.push([entry.key, cursor]);
      if (entry.key === 'broken')
        return Promise.reject(new Error('Unreadable'));
      return Promise.resolve(
        page(entry.key === 'agent-only' ? 'agent' : 'human'),
      );
    },
  );
  expect(reads).toEqual([
    ['unseen', {}],
    ['changed', { after: 'u1' }],
    ['agent-only', { after: 'u1' }],
    ['broken', {}],
  ]);
  expect([...human]).toEqual(['unseen', 'changed']);
  expect([...pages.keys()]).toEqual(['unseen', 'changed', 'agent-only']);
});
it('ignores dead scanner leases and preserves live or legacy leases until expiry', () => {
  const lease = {
    token: 'example',
    expiresAtMs: Date.now() + 10000,
    pid: process.pid,
  };
  expect(scanLeaseAlive(lease)).toBe(true);
  const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  });
  expect(scanLeaseAlive(lease)).toBe(false);
  probe.mockImplementation(() => {
    throw Object.assign(new Error('protected'), { code: 'EPERM' });
  });
  expect(scanLeaseAlive(lease)).toBe(true);
  expect(
    scanLeaseAlive({ token: 'legacy', expiresAtMs: lease.expiresAtMs }),
  ).toBe(true);
  expect(scanLeaseAlive({ ...lease, expiresAtMs: 0 })).toBe(false);
});
it('only complete successful native tool records become observations', () => {
  const tool = {
    id: 'tool1',
    kind: 'tool' as const,
    atMs: 2000,
    text: 'Read export',
    tool: {
      name: 'Read',
      input: '/Example/export.csv',
      output: 'project\nExample',
      status: 'completed' as const,
    },
  };
  const observations = orderMessages(
    [tool],
    'codex:10000000-0000-4000-8000-000000000001',
  );
  expect(observations[0]).toMatchObject({
    author: 'observation',
    role: 'observation',
    observation: { kind: 'tool-result', status: 'completed' },
  });
  expect(
    orderMessages(
      [{ ...tool, tool: { ...tool.tool, status: 'failed' } }],
      'example',
    ),
  ).toEqual([]);
  expect(
    orderMessages(
      [{ ...tool, tool: { ...tool.tool, output: 'Clipped…' } }],
      'example',
    ),
  ).toEqual([]);
});
it('reads back over a gap left by a latest-page fallback until it reaches the last read', async () => {
  const prior = {
    before: null,
    after: 'u1',
    complete: true,
    checkedAtMs: 1,
    touchedAtMs: 1000,
  };
  const at = (atMs: number) => ({
    id: `m${atMs}`,
    kind: 'user' as const,
    author: 'human' as const,
    text: `Message ${atMs}`,
    atMs,
  });
  const pages: Record<string, ConversationPage> = {
    u1: {
      items: [at(4000), at(4500)],
      results: [],
      before: 'o40',
      after: 'u90',
      running: false,
      delta: false,
    },
    o40: {
      items: [at(1500), at(2000)],
      results: [],
      before: 'o30',
      after: null,
      running: null,
      delta: false,
    },
    o30: {
      items: [at(800), at(1200)],
      results: [],
      before: 'o20',
      after: null,
      running: null,
      delta: false,
    },
  };
  const reads: unknown[] = [];
  const page = await readUnread(
    { ...chat, touchedAtMs: 5000 },
    prior,
    (cursor) => {
      reads.push(cursor);
      return Promise.resolve(pages[cursor.after ?? cursor.before ?? '']!);
    },
  );
  expect(reads).toEqual([
    { after: 'u1' },
    { before: 'o40' },
    { before: 'o30' },
  ]);
  expect(page.items.map((item) => item.atMs)).toEqual([
    800, 1200, 1500, 2000, 4000, 4500,
  ]);
  expect(page).toMatchObject({ delta: true, before: null, after: 'u90' });
  // A closed gap keeps the completed history and moves the incremental cursor.
  expect(nextScanCursor(page, prior, 5000)).toMatchObject({
    before: null,
    after: 'u90',
    complete: true,
    touchedAtMs: 5000,
  });
});

it('falls back to backfill when the native change log exceeds one page', () => {
  const prior = {
    before: null,
    after: 'u1',
    complete: true,
    checkedAtMs: 1,
    touchedAtMs: 1,
  };
  const page = {
    items: [],
    results: [],
    before: 'o40',
    after: 'u50',
    running: false,
    delta: false,
  };
  expect(scanReadCursor(prior)).toEqual({ after: 'u1' });
  const next = nextScanCursor(page, prior, 2);
  expect(next).toMatchObject({
    complete: false,
    before: 'o40',
    after: 'u50',
    touchedAtMs: 2,
  });
  expect(scanReadCursor(next)).toEqual({ before: 'o40' });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) {
    expect(path.dirname(path.resolve(directory))).toBe(
      path.resolve(os.tmpdir()),
    );
    expect(path.basename(directory).startsWith('order-scan-')).toBe(true);
    rmSync(path.resolve(directory), { recursive: true, force: true });
  }
});
const chat: Chat = {
  key: 'codex:10000000-0000-4000-8000-000000000001',
  nativeId: '10000000-0000-4000-8000-000000000001',
  source: 'codex',
  title: 'Example scan',
  project: 'Example',
  status: 'idle',
  touchedAtMs: 1000,
  href: null,
};
function fixture(): CentralConfig {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'order-scan-'));
  directories.push(dataDir);
  vi.mocked(orderInventory).mockResolvedValue({
    owners: [],
    chats: [chat],
    errors: [],
  });
  vi.mocked(classifyOrders).mockResolvedValue({ proposals: [] });
  return {
    dataDir,
    orderRegisterDir: dataDir,
    codexHome: dataDir,
    claudeSessionRoots: [dataDir],
    claudeTranscriptRoot: dataDir,
    relations: [],
  };
}
const item = {
  id: 'human1',
  kind: 'user' as const,
  author: 'human' as const,
  text: 'Build the export',
  atMs: 500,
};

it('persists backfill position and then changes to the incremental cursor without rereading classified messages', async () => {
  const config = fixture();
  vi.mocked(readCentralConversation)
    .mockResolvedValueOnce({
      items: [item],
      results: [],
      before: 'o10',
      after: 'u30',
      running: false,
      delta: false,
    })
    .mockResolvedValueOnce({
      items: [{ ...item, id: 'older', atMs: 100 }],
      results: [],
      before: null,
      after: null,
      running: null,
      delta: false,
    });
  startOrderScan(config);
  startOrderScan(config);
  await vi.waitFor(() => expect(orderScanState(config).running).toBe(false));
  expect(withOrders(config, orderCursors).get(chat.key)).toMatchObject({
    before: 'o10',
    after: 'u30',
    complete: false,
  });
  startOrderScan(config);
  await vi.waitFor(() => expect(orderScanState(config).running).toBe(false));
  expect(vi.mocked(readCentralConversation).mock.calls[1]?.[2]).toEqual({
    before: 'o10',
  });
  expect(withOrders(config, orderCursors).get(chat.key)).toMatchObject({
    after: 'u30',
    complete: true,
  });
  expect(classifyOrders).toHaveBeenCalledTimes(2);
  startOrderScan(config);
  await vi.waitFor(() => expect(orderScanState(config).running).toBe(false));
  expect(readCentralConversation).toHaveBeenCalledTimes(2);
});

it('a classifier failure preserves the source cursor and retries the original page', async () => {
  const config = fixture();
  vi.mocked(readCentralConversation).mockResolvedValue({
    items: [item],
    results: [],
    before: 'o1',
    after: 'u2',
    running: false,
    delta: false,
  });
  vi.mocked(classifyOrders).mockRejectedValueOnce(
    new Error('Synthetic inference failure'),
  );
  startOrderScan(config);
  await vi.waitFor(() => expect(orderScanState(config).running).toBe(false));
  expect(withOrders(config, orderSources)).toEqual([]);
  expect(withOrders(config, orderRows)).toEqual([]);
  expect(withOrders(config, orderCursors).get(chat.key)?.after).toBeNull();
  expect(orderScanState(config).error).toContain('Synthetic');
  startOrderScan(config);
  await vi.waitFor(() => expect(orderScanState(config).running).toBe(false));
  expect(withOrders(config, orderSources)).toHaveLength(1);
});

it('bounds classifier input while preserving every deferred source for a later round', () => {
  const messages = Array.from({ length: 8 }, (_, n) =>
    SourceMessage.parse({
      key: `k${n}`,
      chatKey: chat.key,
      messageId: `m${n}`,
      text: 'x'.repeat(20000),
      role: 'user',
      author: 'human',
      atMs: n,
    }),
  );
  const { batch, combined } = classifierMessages(messages, []);
  expect(batch).toHaveLength(3);
  expect(combined.reduce((sum, source) => sum + source.text.length, 0)).toBe(
    60000,
  );
  expect(() =>
    orderMessages([{ ...item, text: 'x'.repeat(40000) }], chat.key),
  ).toThrow(/förkortad/u);
  expect(
    orderMessages([{ ...item, author: undefined }], chat.key)[0]?.author,
  ).toBe('unknown');
});
