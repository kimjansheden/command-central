import { existsSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

register(
  new URL('../../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { createCodexFixture } =
  await import('../../chat-core/main/sources/__fixtures__/codexFixture.ts');
const { encodeProjectDir } =
  await import('../../chat-core/main/sources/claude/transcriptTail.ts');

/**
 * A large synthetic Claude and Codex store for the performance tests. All
 * content is invented. The big files (the history database and the long
 * transcripts) are built once in the temp folder and reused; the metadata
 * that carries timestamps is written again on every run.
 */

export const SHAPE = {
  codexThreads: 400,
  /** Threads touched within the last minutes, whose rollout tails a refresh reads. */
  recentCodex: 12,
  historyThreads: 100,
  itemsPerHistoryThread: 3000,
  claudeSessions: 300,
  recentClaude: 12,
  /** Size of each recent rollout and transcript. */
  longFileBytes: 16 * 1024 * 1024,
};

const ROOT = path.join(os.tmpdir(), 'command-central-perf-store-v1');
const READY = path.join(ROOT, 'ready.json');
const CWD = 'C:\\Example\\perf-project';

export function threadId(index) {
  return `${(0x50000000 + index).toString(16)}-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

export function claudeId(index) {
  return `local_perf-${index.toString().padStart(4, '0')}`;
}

const filler = (size) =>
  'Synthetic text for size. '.repeat(Math.ceil(size / 25)).slice(0, size);

function rolloutLine(n) {
  const kind = n % 4;
  const payload =
    kind === 0
      ? {
          type: 'message',
          id: `msg-${n}`,
          role: 'user',
          content: [{ type: 'input_text', text: filler(700) }],
        }
      : kind === 1
        ? {
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: `**Step ${n}**` }],
          }
        : kind === 2
          ? {
              type: 'function_call',
              call_id: `call-${n}`,
              name: 'shell',
              arguments: JSON.stringify({ command: `echo ${n}` }),
            }
          : {
              type: 'function_call_output',
              call_id: `call-${n - 1}`,
              output: filler(800),
            };
  return JSON.stringify({
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'response_item',
    payload,
  });
}

function transcriptLine(n) {
  const kind = n % 4;
  const base = {
    uuid: `uuid-${n}`,
    timestamp: '2026-01-01T00:00:00.000Z',
    isSidechain: false,
  };
  if (kind === 0)
    return JSON.stringify({
      ...base,
      type: 'user',
      message: { role: 'user', content: filler(700) },
    });
  if (kind === 1)
    return JSON.stringify({
      ...base,
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: filler(700) }],
      },
    });
  if (kind === 2)
    return JSON.stringify({
      ...base,
      type: 'assistant',
      message: {
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: `toolu_${n}`,
            name: 'Bash',
            input: { command: `echo ${n}` },
          },
        ],
      },
    });
  return JSON.stringify({
    ...base,
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: `toolu_${n - 1}`,
          content: filler(800),
        },
      ],
    },
  });
}

/** Writes about `bytes` of lines; the file ends with a running turn's last line. */
async function writeLong(file, line, last, bytes) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const block =
    Array.from({ length: 1000 }, (_, n) => line(n)).join('\n') + '\n';
  const handle = await fsp.open(file, 'w');
  try {
    for (let written = 0; written < bytes; written += block.length)
      await handle.write(block);
    await handle.write(`${last}\n`);
  } finally {
    await handle.close();
  }
}

function historyItem(n) {
  const kind = n % 4;
  if (kind === 0)
    return [
      'userMessage',
      { type: 'userMessage', content: [{ type: 'text', text: filler(700) }] },
    ];
  if (kind === 1)
    return ['agentMessage', { type: 'agentMessage', text: filler(700) }];
  if (kind === 2)
    return [
      'reasoning',
      { type: 'reasoning', summary: [`**Step ${n}**`], content: [] },
    ];
  return [
    'commandExecution',
    {
      type: 'commandExecution',
      command: `echo ${n}`,
      commandActions: [{ type: 'unknown', command: `echo ${n}` }],
      status: 'completed',
      exitCode: 0,
      aggregatedOutput: filler(800),
    },
  ];
}

function writeHistory(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE thread_turns (
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, rollout_ordinal INTEGER NOT NULL,
        status TEXT NOT NULL, started_at INTEGER, completed_at INTEGER,
        PRIMARY KEY (thread_id, turn_id));
      CREATE UNIQUE INDEX idx_thread_turns_page ON thread_turns(thread_id, rollout_ordinal);
      CREATE TABLE thread_items (
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
        rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, item_json TEXT NOT NULL,
        item_type TEXT NOT NULL DEFAULT '', updated_at_ordinal INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (thread_id, turn_id, item_id));
      CREATE UNIQUE INDEX idx_thread_items_page ON thread_items(thread_id, rollout_ordinal);
      CREATE INDEX idx_thread_items_updated_page ON thread_items(thread_id, updated_at_ordinal);
      BEGIN;
    `);
    const items = Array.from({ length: 4 }, (_, kind) => {
      const [type, json] = historyItem(kind);
      return [type, JSON.stringify(json)];
    });
    const insertItem = db.prepare(
      'INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertTurn = db.prepare(
      'INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?)',
    );
    const at = Math.ceil(Date.now() / 1000) + 1;
    for (let thread = 0; thread < SHAPE.historyThreads; thread += 1) {
      const id = threadId(thread);
      for (let n = 0; n < SHAPE.itemsPerHistoryThread; n += 1) {
        if (n % 100 === 0)
          insertTurn.run(id, `turn-${n}`, n, 'completed', at, at);
        const [type, json] = items[n % 4];
        insertItem.run(
          id,
          `turn-${n - (n % 100)}`,
          `item-${n}`,
          n,
          at * 1000,
          json,
          type,
          n,
        );
      }
    }
    db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
}

export function rolloutPath(index) {
  return path.join(
    ROOT,
    'codex',
    'sessions',
    `rollout-${threadId(index)}.jsonl`,
  );
}

export function transcriptPath(index) {
  return path.join(
    ROOT,
    'claude',
    'projects',
    encodeProjectDir(CWD),
    `cli-${index}.jsonl`,
  );
}

async function buildLargeFiles() {
  await fsp.rm(ROOT, { recursive: true, force: true });
  await fsp.mkdir(path.join(ROOT, 'codex'), { recursive: true });
  const running = JSON.stringify({
    type: 'event_msg',
    payload: { type: 'task_started' },
  });
  for (let index = 0; index < SHAPE.codexThreads; index += 1)
    await writeLong(
      rolloutPath(index),
      rolloutLine,
      running,
      index < SHAPE.recentCodex ? SHAPE.longFileBytes : 2048,
    );
  const toolUse = transcriptLine(2);
  for (let index = 0; index < SHAPE.claudeSessions; index += 1)
    await writeLong(
      transcriptPath(index),
      transcriptLine,
      toolUse,
      index < SHAPE.recentClaude ? SHAPE.longFileBytes : 4096,
    );
  // Written last, with turns recorded after every rollout write, so the history describes its threads.
  writeHistory(path.join(ROOT, 'codex', 'thread_history_1.sqlite'));
  await fsp.writeFile(READY, JSON.stringify(SHAPE));
}

/** Writes the metadata with current timestamps; recent threads and sessions were touched a minute ago. */
async function writeMetadata(now) {
  const codexHome = path.join(ROOT, 'codex');
  for (const name of [
    'state_5.sqlite',
    'state_5.sqlite-wal',
    'state_5.sqlite-shm',
  ])
    await fsp.rm(path.join(codexHome, name), { force: true });
  const touched = (index, recent) =>
    index < recent ? now - 60_000 : now - 40 * 86_400_000 - index;
  const fixture = await createCodexFixture(codexHome, {
    hostKey: `local:${codexHome}`,
    threads: Array.from({ length: SHAPE.codexThreads }, (_, index) => ({
      id: threadId(index),
      title: `Synthetic thread ${index}`,
      cwd: CWD,
      rolloutPath: rolloutPath(index),
      createdAtMs: touched(index, SHAPE.recentCodex) - 3_600_000,
      updatedAtMs: touched(index, SHAPE.recentCodex),
      recencyAtMs: touched(index, SHAPE.recentCodex),
    })),
  });
  fixture.close();
  await fsp.writeFile(
    path.join(codexHome, 'session_index.jsonl'),
    Array.from({ length: SHAPE.codexThreads }, (_, index) =>
      JSON.stringify({
        id: threadId(index),
        thread_name: `Synthetic thread ${index}`,
      }),
    ).join('\n') + '\n',
  );
  // The recent chats' long files were last written a minute ago, as their metadata says.
  const recentAt = new Date(now - 60_000);
  for (let index = 0; index < SHAPE.recentCodex; index += 1)
    await fsp.utimes(rolloutPath(index), recentAt, recentAt);
  for (let index = 0; index < SHAPE.recentClaude; index += 1)
    await fsp.utimes(transcriptPath(index), recentAt, recentAt);
  const sessionDir = path.join(ROOT, 'claude', 'sessions', 'acct', 'org');
  await fsp.rm(path.join(ROOT, 'claude', 'sessions'), {
    recursive: true,
    force: true,
  });
  await fsp.mkdir(sessionDir, { recursive: true });
  for (let index = 0; index < SHAPE.claudeSessions; index += 1) {
    const at = touched(index, SHAPE.recentClaude);
    await fsp.writeFile(
      path.join(sessionDir, `${claudeId(index)}.json`),
      JSON.stringify({
        sessionId: claudeId(index),
        cliSessionId: `cli-${index}`,
        cwd: CWD,
        title: `Synthetic session ${index}`,
        createdAt: at - 3_600_000,
        lastActivityAt: at,
        lastFocusedAt: at,
      }),
    );
  }
}

/** The store and a fresh data folder for one test run. */
export async function perfStore() {
  if (
    !existsSync(READY) ||
    (await fsp.readFile(READY, 'utf8')) !== JSON.stringify(SHAPE)
  )
    await buildLargeFiles();
  await writeMetadata(Date.now());
  const dataDir = await fsp.mkdtemp(
    path.join(os.tmpdir(), 'central-perf-data-'),
  );
  return {
    root: ROOT,
    config: {
      codexHome: path.join(ROOT, 'codex'),
      claudeSessionRoots: [path.join(ROOT, 'claude', 'sessions')],
      claudeTranscriptRoot: path.join(ROOT, 'claude', 'projects'),
      dataDir,
      relations: [],
    },
    historyDbPath: path.join(ROOT, 'codex', 'thread_history_1.sqlite'),
    cleanup: () => fsp.rm(dataDir, { recursive: true, force: true }),
  };
}
