import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import type { ConversationCursor } from '../../../shared/contracts';
import { createNodeReadOnlyFs } from '../fs';
import { PAGE_ITEMS } from '../conversation';
import {
  makeTempDir,
  removeTempDirs,
  writeAged,
} from '../__fixtures__/tempDir';
import {
  codexHistoryItem,
  codexRolloutEntries,
  hasCodexReply,
  readCodexConversation,
} from './conversationPage';

afterEach(removeTempDirs);

const THREAD = '50000000-0000-4000-8000-00000000000a';
const OLD_THREAD = '50000000-0000-4000-8000-00000000000b';
const NOW = 10_000_000;

type Item = { type: string; json: unknown };

function writeHistory(
  dir: string,
  items: readonly Item[],
  turnStatus = 'completed',
  turnAtMs = NOW,
): string {
  const file = path.join(dir, 'thread_history_1.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
        rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL,
        item_json TEXT NOT NULL, item_type TEXT NOT NULL DEFAULT '',
        updated_at_ordinal INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (thread_id, turn_id, item_id)
      );
      CREATE UNIQUE INDEX idx_thread_items_page ON thread_items(thread_id, rollout_ordinal);
      CREATE INDEX idx_thread_items_updated_page ON thread_items(thread_id, updated_at_ordinal);
      CREATE TABLE thread_turns (
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
        rollout_ordinal INTEGER NOT NULL, status TEXT NOT NULL,
        started_at INTEGER, completed_at INTEGER,
        PRIMARY KEY (thread_id, turn_id)
      );
    `);
    // Codex stores turn times in whole seconds.
    const turnAt = Math.floor(turnAtMs / 1000);
    db.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?)').run(
      THREAD,
      'turn',
      0,
      turnStatus,
      turnAt,
      turnStatus === 'inProgress' ? null : turnAt,
    );
    items.forEach((item, ordinal) => {
      insertItem(db, ordinal, item, NOW - items.length + ordinal);
    });
  } finally {
    db.close();
  }
  return file;
}

function insertItem(
  db: DatabaseSync,
  ordinal: number,
  item: Item,
  createdAtMs: number,
  updatedOrdinal = ordinal,
): void {
  db.prepare(
    'INSERT OR REPLACE INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    THREAD,
    'turn',
    `item-${ordinal}`,
    ordinal,
    createdAtMs,
    JSON.stringify(item.json),
    item.type,
    updatedOrdinal,
  );
}

function writeState(
  dir: string,
  rolloutPath: string,
  threadId = OLD_THREAD,
): string {
  const file = path.join(dir, 'state_5.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)');
    db.prepare('INSERT INTO threads VALUES (?, ?)').run(threadId, rolloutPath);
  } finally {
    db.close();
  }
  return file;
}

const user = (text: string): Item => ({
  type: 'userMessage',
  json: { type: 'userMessage', content: [{ type: 'text', text }] },
});
const agent = (text: string): Item => ({
  type: 'agentMessage',
  json: { type: 'agentMessage', text },
});
const command: Item = {
  type: 'commandExecution',
  json: {
    type: 'commandExecution',
    command: 'shell -Command "npm test"',
    commandActions: [{ type: 'unknown', command: 'npm test' }],
    status: 'completed',
    exitCode: 1,
    aggregatedOutput: '1 failed',
  },
};

function row(item: Item, id = 'item'): Record<string, unknown> {
  return {
    item_id: id,
    created_at_ms: 5,
    item_type: item.type,
    item_json: JSON.stringify(item.json),
  };
}

describe('codexHistoryItem', () => {
  it('shows reasoning summaries and each kind of recorded activity', () => {
    expect(
      codexHistoryItem(
        row({
          type: 'reasoning',
          json: { summary: ['**Checking the build**'], content: [] },
        }),
      ),
    ).toEqual({
      id: 'item',
      kind: 'reasoning',
      text: 'Checking the build',
      atMs: 5,
    });
    expect(
      codexHistoryItem(row({ type: 'reasoning', json: { summary: [] } })),
    ).toBeNull();
    expect(codexHistoryItem(row(command))).toMatchObject({
      kind: 'tool',
      text: 'npm test',
      tool: {
        name: 'Kommando',
        input: 'npm test',
        output: '1 failed',
        status: 'failed',
      },
    });
    expect(
      codexHistoryItem(
        row({
          type: 'mcpToolCall',
          json: {
            server: 'example',
            tool: 'lookup',
            status: 'inProgress',
            arguments: { query: 'synthetic' },
            result: null,
          },
        }),
      ),
    ).toMatchObject({
      text: 'synthetic',
      tool: { name: 'example.lookup', status: 'running' },
    });
    expect(
      codexHistoryItem(
        row({
          type: 'fileChange',
          json: {
            status: 'completed',
            changes: [{ path: 'C:/example/a.ts', diff: '+line' }],
          },
        }),
      ),
    ).toMatchObject({
      text: 'C:/example/a.ts',
      tool: { name: 'Filändring', diff: '+line', status: 'completed' },
    });
    expect(
      codexHistoryItem(row({ type: 'contextCompaction', json: {} })),
    ).toBeNull();
  });
});

describe('readCodexConversation timestamp precision', () => {
  it('reads active history rather than an inherited rollout written within the same second', async () => {
    const dir = await makeTempDir();
    const rollout = path.join(dir, 'inherited.jsonl');
    const startedAtMs = NOW - 45 * 60_000;
    await writeAged(
      rollout,
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
      startedAtMs + 500,
      0,
    );
    const page = await readCodexConversation(
      {
        fs: createNodeReadOnlyFs(),
        historyDbPath: writeHistory(
          dir,
          [agent('Current work')],
          'inProgress',
          startedAtMs,
        ),
        stateDbPath: writeState(dir, rollout, THREAD),
        nowMs: NOW,
      },
      THREAD,
      {},
    );
    expect(page.running).toBe(true);
    expect(page.items.map((item) => item.text)).toEqual(['Current work']);
  });
});

describe('readCodexConversation', () => {
  it('pages messages and activity from the history database', async () => {
    const dir = await makeTempDir();
    const items = Array.from({ length: 40 }, (_, n) =>
      n % 2 === 0 ? user(`question ${n}`) : agent(`answer ${n}`),
    ).flatMap((item) => [item, command]);
    const deps = {
      fs: createNodeReadOnlyFs(),
      historyDbPath: writeHistory(dir, items),
      stateDbPath: path.join(dir, 'missing.sqlite'),
      nowMs: NOW,
    };
    const latest = await readCodexConversation(deps, THREAD, {});
    expect(latest.items).toHaveLength(PAGE_ITEMS);
    expect(latest.items.at(-1)?.kind).toBe('tool');
    expect(latest.items.at(-2)).toMatchObject({
      kind: 'assistant',
      text: 'answer 39',
    });
    expect(latest.before).toBe('o20');
    expect(latest.running).toBe(false);
    const older = await readCodexConversation(deps, THREAD, {
      before: latest.before ?? '',
    });
    expect(older.items).toHaveLength(20);
    expect(older.items[0]?.text).toBe('question 0');
    expect(older.before).toBeNull();
  });

  it('returns only items added or updated after a change cursor', async () => {
    const dir = await makeTempDir();
    const historyDbPath = writeHistory(
      dir,
      [user('go'), command],
      'inProgress',
    );
    const deps = {
      fs: createNodeReadOnlyFs(),
      historyDbPath,
      stateDbPath: path.join(dir, 'missing.sqlite'),
      nowMs: NOW,
    };
    const first = await readCodexConversation(deps, THREAD, {});
    expect(first.after).toBe('u1');
    const db = new DatabaseSync(historyDbPath);
    try {
      // The command finishes in place and a reply follows.
      insertItem(db, 1, command, NOW - 1, 3);
      insertItem(db, 2, agent('Done'), NOW, 2);
    } finally {
      db.close();
    }
    const changes = await readCodexConversation(deps, THREAD, {
      after: first.after ?? '',
    });
    expect(changes.delta).toBe(true);
    expect(changes.items.map((item) => item.id)).toEqual(['item-1', 'item-2']);
    expect(changes.after).toBe('u3');
    expect(changes.running).toBe(true);
    const none = await readCodexConversation(deps, THREAD, {
      after: changes.after ?? '',
    });
    expect(none).toMatchObject({ items: [], after: 'u3', delta: true });
  });

  it('reports a running turn only while the thread keeps recording items', async () => {
    const dir = await makeTempDir();
    const historyDbPath = writeHistory(
      dir,
      [user('go'), command],
      'inProgress',
    );
    const read = (nowMs: number) =>
      readCodexConversation(
        {
          fs: createNodeReadOnlyFs(),
          historyDbPath,
          stateDbPath: path.join(dir, 'missing.sqlite'),
          nowMs,
        },
        THREAD,
        {},
      );
    expect((await read(NOW)).running).toBe(true);
    expect((await read(NOW + 60 * 60_000)).running).toBe(false);
  });

  it('falls back to the rollout file for a thread without history rows', async () => {
    const dir = await makeTempDir();
    const rollout = path.join(dir, 'rollout.jsonl');
    await fsp.writeFile(
      rollout,
      [
        {
          type: 'response_item',
          timestamp: '2026-01-02T03:04:05.000Z',
          payload: {
            type: 'message',
            id: 'msg-user',
            role: 'user',
            content: [
              { type: 'input_text', text: '# AGENTS.md instructions for C:/x' },
              { type: 'input_text', text: 'Please do it' },
            ],
          },
        },
        { type: 'event_msg', payload: { type: 'task_started' } },
        {
          type: 'response_item',
          payload: {
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: '**Planning**' }],
          },
        },
        {
          type: 'response_item',
          payload: {
            type: 'function_call',
            call_id: 'call-1',
            name: 'shell',
            arguments: '{"command":"ls"}',
          },
        },
        {
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'call-1',
            output: 'a.ts',
          },
        },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            id: 'msg-agent',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Done' }],
          },
        },
        { type: 'event_msg', payload: { type: 'task_complete' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    const page = await readCodexConversation(
      {
        fs: createNodeReadOnlyFs(),
        historyDbPath: writeHistory(dir, []),
        stateDbPath: writeState(dir, rollout),
        nowMs: Date.now(),
      },
      OLD_THREAD,
      {},
    );
    expect(
      page.items.map((item) => [item.kind, item.text, item.tool?.output]),
    ).toEqual([
      ['user', 'Please do it', undefined],
      ['reasoning', 'Planning', undefined],
      ['tool', 'ls', 'a.ts'],
      ['assistant', 'Done', undefined],
    ]);
    expect(page.before).toBeNull();
    expect(page.running).toBe(false);
  });

  it('reads the rollout of an older chat that Codex has packed, page by page', async () => {
    const dir = await makeTempDir();
    const rollout = path.join(dir, 'rollout.jsonl');
    const texts = Array.from({ length: 90 }, (_, index) => `Message ${index}`);
    await fsp.writeFile(
      `${rollout}.zst`,
      zstdCompressSync(
        texts
          .map(
            (text, index) =>
              `${JSON.stringify({
                type: 'response_item',
                payload: {
                  type: 'message',
                  id: `synthetic-${index}`,
                  role: 'assistant',
                  content: [{ type: 'output_text', text }],
                },
              })}\n`,
          )
          .join(''),
      ),
    );
    const deps = {
      fs: createNodeReadOnlyFs(),
      historyDbPath: writeHistory(dir, []),
      stateDbPath: writeState(dir, rollout),
      nowMs: Date.now(),
    };
    const read = (cursor: ConversationCursor) =>
      readCodexConversation(deps, OLD_THREAD, cursor);
    const latest = await read({});
    expect(latest).toMatchObject({ running: false, delta: false });
    const shown = [...latest.items];
    for (let before = latest.before; before !== null;) {
      const older = await read({ before });
      shown.unshift(...older.items);
      before = older.before;
    }
    expect(shown.map((item) => item.text)).toEqual(texts);
    // Nothing is added to a packed chat, so following it finds no changes.
    expect(await read({ after: latest.after! })).toMatchObject({
      items: [],
      after: latest.after,
      delta: true,
    });
  });

  it('reads the rollout when it was written after the latest recorded turn', async () => {
    const dir = await makeTempDir();
    const rollout = path.join(dir, 'rollout.jsonl');
    await fsp.writeFile(
      rollout,
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          id: 'msg-latest',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Latest from the rollout' }],
        },
      }) + '\n',
    );
    const { mtimeMs } = await fsp.stat(rollout);
    const deps = (turnAtMs: number) => ({
      fs: createNodeReadOnlyFs(),
      historyDbPath: writeHistory(
        dir,
        [user('Old question in the history')],
        'interrupted',
        turnAtMs,
      ),
      stateDbPath: writeState(dir, rollout, THREAD),
      nowMs: mtimeMs,
    });
    const newer = await readCodexConversation(
      deps(mtimeMs - 2 * 60 * 60_000),
      THREAD,
      {},
    );
    expect(newer.items.map((item) => item.text)).toEqual([
      'Latest from the rollout',
    ]);
    expect(newer.before).toBeNull();
    await fsp.rm(path.join(dir, 'thread_history_1.sqlite'));
    await fsp.rm(path.join(dir, 'state_5.sqlite'));
    // A turn recorded after the rollout's last write keeps the history in charge.
    const current = await readCodexConversation(
      deps(mtimeMs + 60_000),
      THREAD,
      {},
    );
    expect(current.items.map((item) => item.text)).toEqual([
      'Old question in the history',
    ]);
  });

  it('reports a thread that neither store knows', async () => {
    const dir = await makeTempDir();
    await expect(
      readCodexConversation(
        {
          fs: createNodeReadOnlyFs(),
          historyDbPath: path.join(dir, 'missing-history.sqlite'),
          stateDbPath: writeState(dir, path.join(dir, 'rollout.jsonl')),
          nowMs: NOW,
        },
        THREAD,
        {},
      ),
    ).rejects.toThrow('Codex thread not found');
  });
});

describe('hasCodexReply', () => {
  const MESSAGE = '50000000-0000-4000-8000-000000000021';
  const OTHER = '50000000-0000-4000-8000-000000000022';
  const header = (id: string) =>
    `[bridge message ${id}] From: Commander-in-Chief (command-central.operator) → To: Assistant`;

  it('checks the native reply with the exact message ID in the recipient thread', async () => {
    const dir = await makeTempDir();
    const reply = {
      type: 'functionCallOutput',
      json: {
        name: 'send_message_to_thread',
        namespace: 'codex_app',
        output: [
          '<codex_delegation>',
          `  <source_thread_id>${THREAD}</source_thread_id>`,
          '  <input>From: Commander-in-Chief → To: Assistant',
          '[Roles: synthetic]',
          header(MESSAGE),
          'Synthetic reply that quotes a different header:',
          `${header(OTHER)}</input>`,
          '</codex_delegation>',
        ].join('\n'),
      },
    };
    const deps = {
      fs: createNodeReadOnlyFs(),
      historyDbPath: writeHistory(dir, [reply, agent(header(OTHER))]),
      stateDbPath: path.join(dir, 'missing-state.sqlite'),
    };
    await expect(hasCodexReply(deps, THREAD, MESSAGE)).resolves.toBe(true);
    await expect(hasCodexReply(deps, THREAD, OTHER)).resolves.toBe(false);
    await expect(hasCodexReply(deps, OLD_THREAD, MESSAGE)).resolves.toBe(false);
  });

  it('can confirm a steering message from the rollout before indexing', async () => {
    const dir = await makeTempDir();
    const rollout = path.join(dir, 'rollout.jsonl');
    const response = (role: string, id: string) => ({
      type: 'response_item',
      payload: {
        type: 'message',
        role,
        content: [
          { type: 'input_text', text: `${header(id)}\nSynthetic reply` },
        ],
      },
    });
    await fsp.writeFile(
      rollout,
      [response('user', MESSAGE), response('assistant', OTHER)]
        .map((item) => JSON.stringify(item) + '\n')
        .join(''),
    );
    const deps = {
      fs: createNodeReadOnlyFs(),
      historyDbPath: path.join(dir, 'missing-history.sqlite'),
      stateDbPath: writeState(dir, rollout, THREAD),
    };
    await expect(hasCodexReply(deps, THREAD, MESSAGE)).resolves.toBe(true);
    await expect(hasCodexReply(deps, THREAD, OTHER)).resolves.toBe(false);
  });
});

describe('codexRolloutEntries', () => {
  it('shows the original opening message from Command Central in both history stores', () => {
    const output = [
      '<codex_delegation>',
      '  <source_thread_id>50000000-0000-4000-8000-000000000001</source_thread_id>',
      '  <input>Requested by: Command Central operator',
      '',
      'Synthetic request with åäö, &lt;sample&gt;, A &amp; B and &amp;lt;.',
      '',
      '',
      'Second paragraph.</input>',
      '</codex_delegation>',
    ].join('\n');
    const payload = {
      type: 'function_call_output',
      id: 'opening-message',
      name: 'send_message_to_thread',
      namespace: 'codex_app',
      output,
    };
    const expected = {
      kind: 'user',
      text: 'Synthetic request with åäö, <sample>, A & B and &lt;.\n\n\nSecond paragraph.',
    };
    expect(
      codexRolloutEntries({ type: 'response_item', payload }, 0),
    ).toMatchObject([expected]);
    const history = (value: typeof payload) =>
      codexHistoryItem({
        item_id: payload.id,
        item_type: 'functionCallOutput',
        item_json: JSON.stringify(value),
      });
    expect(history(payload)).toMatchObject(expected);
    expect(
      history({
        ...payload,
        output: output.replace('Command Central operator', 'Another agent'),
      }),
    ).toBeNull();
  });

  it('shows an operator prompt delivered by the Desktop app in both history stores', () => {
    const output =
      '<codex_delegation>\n<input>[bridge message 50000000-0000-4000-8000-000000000001] From: Commander-in-Chief (command-central.operator) → To: Assistant\nSynthetic question\n\n[Roles: synthetic]</input>\n</codex_delegation>';
    const payload = {
      type: 'function_call_output',
      id: 'item-1',
      name: 'send_message_to_thread',
      namespace: 'codex_app',
      output,
    };
    const expected = { kind: 'user', text: 'Synthetic question' };
    expect(
      codexRolloutEntries({ type: 'response_item', payload }, 0),
    ).toMatchObject([expected]);
    expect(
      codexHistoryItem({
        item_type: 'functionCallOutput',
        item_json: JSON.stringify(payload),
      }),
    ).toMatchObject(expected);
    expect(
      codexHistoryItem({
        item_type: 'functionCallOutput',
        item_json: JSON.stringify({ ...payload, name: 'other' }),
      }),
    ).toBeNull();
  });
  it('shows the commands a code-mode script runs', () => {
    expect(
      codexRolloutEntries(
        {
          type: 'response_item',
          payload: {
            type: 'custom_tool_call',
            call_id: 'call-1',
            name: 'exec',
            input:
              'const r = await tools.exec_command({cmd: "git status --short", workdir: "C:/example"});\n' +
              'await tools.exec_command({ cmd : "npm test \\"quoted\\"" });',
          },
        },
        0,
      ),
    ).toMatchObject([
      {
        id: 'call-1',
        text: 'git status --short',
        tool: {
          name: 'Kommando',
          input: 'git status --short\n\nnpm test "quoted"',
        },
      },
    ]);
  });

  it('ignores lifecycle events and other roles', () => {
    expect(
      codexRolloutEntries({ type: 'event_msg', payload: { type: 'x' } }, 0),
    ).toEqual([]);
    expect(
      codexRolloutEntries(
        {
          type: 'response_item',
          payload: { type: 'message', role: 'developer', content: [] },
        },
        0,
      ),
    ).toEqual([]);
  });
});
