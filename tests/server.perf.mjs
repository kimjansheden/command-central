import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  claudeId,
  perfStore,
  SHAPE,
  threadId,
  transcriptPath,
} from './perf/store.mjs';
import {
  collectGarbage,
  countingFs,
  measure,
  processIo,
  report,
} from './perf/measure.mjs';

const { dispatchCentral } = await import('../src/dispatch.ts');
const { readCentralConversation } = await import('../src/sources.ts');
const { createNodeReadOnlyFs } =
  await import('../chat-core/main/sources/fs.ts');

/**
 * Budgets for the server against a large synthetic store (see perf/store.mjs).
 * Each limit leaves room for slower machines while staying far below what a
 * whole-file or unindexed read of that store would cost.
 */
const MB = 1024 * 1024;
const KB = 1024;
// First refresh: reads the Codex state database and parses every session file.
const COLD_REFRESH_READ_BYTES = 48 * MB;
// Later refreshes read tails of recently touched chats and changed metadata only.
const WARM_REFRESH_READ_BYTES = 12 * MB;
// A refresh writes only Command Central's own small data files when they change;
// a copy of the Codex state database would cost several hundred kilobytes or more.
const WARM_REFRESH_WRITE_BYTES = 16 * KB;
// CPU per warm refresh; it runs every 30 seconds while a window is visible.
const WARM_REFRESH_CPU_MS = 1500;
const WARM_REFRESH_WALL_MS = 3000;
// A live tick reads the session file and the appended lines, nothing older.
const LIVE_TICK_FS_BYTES = 64 * KB;
// A live tick on the history database is a few index lookups.
const LIVE_TICK_PROCESS_READ_BYTES = 512 * KB;
const LIVE_TICK_CPU_MS = 50;
// Over many refreshes and ticks, live memory stays where it settled.
const HEAP_GROWTH_BYTES = 8 * MB;
// The native allocator swings by about 30 MB; a database left open per tick would add hundreds.
const RSS_GROWTH_BYTES = 96 * MB;
// The server process right after a busy period: Node, its modules and the source caches.
const SERVER_BUSY_RSS_BYTES = 192 * MB;
// Once idle, V8 returns its spare heap; the TypeScript compiler is never loaded.
const SERVER_IDLE_RSS_BYTES = 128 * MB;
// A server with no requests touches no files and spends next to no CPU.
const IDLE_READ_BYTES = 64 * KB;
const IDLE_CPU_MS = 50;
const IDLE_SECONDS = 10;
// V8 returns spare memory 5 to 10 seconds after the last request; that is not idle time.
const SETTLE_SECONDS = 12;
const SERVER_CYCLES = 30;

const MEMORY_CYCLES = 200;
const WARM_CYCLES = 5;

let store;

before(async () => {
  store = await perfStore();
});

after(async () => {
  await store?.cleanup();
});

const snapshot = () => dispatchCentral(store.config, { action: 'snapshot' });

test('a refresh reads tails and changed metadata, not whole stores', async () => {
  const cold = await measure(snapshot);
  assert.equal(
    cold.value.chats.length,
    SHAPE.codexThreads + SHAPE.claudeSessions,
  );
  console.log('Refresh cycle');
  report('cold read', cold.readBytes, COLD_REFRESH_READ_BYTES, 'bytes');
  assert.ok(cold.readBytes <= COLD_REFRESH_READ_BYTES);
  // Codex writes its state database while it works; each refresh sees a changed one.
  const writer = new DatabaseSync(
    path.join(store.config.codexHome, 'state_5.sqlite'),
  );
  const touch = writer.prepare(
    'UPDATE threads SET recency_at_ms = ? WHERE id = ?',
  );
  const total = { readBytes: 0, writeBytes: 0, cpuMs: 0, wallMs: 0 };
  try {
    for (let cycle = 0; cycle < WARM_CYCLES; cycle += 1) {
      touch.run(Date.now(), threadId(cycle));
      const run = await measure(snapshot);
      for (const key of Object.keys(total)) total[key] += run[key];
    }
  } finally {
    writer.close();
  }
  const perCycle = Object.fromEntries(
    Object.entries(total).map(([key, value]) => [key, value / WARM_CYCLES]),
  );
  report('warm read', perCycle.readBytes, WARM_REFRESH_READ_BYTES, 'bytes');
  report('warm write', perCycle.writeBytes, WARM_REFRESH_WRITE_BYTES, 'bytes');
  report('warm CPU', perCycle.cpuMs, WARM_REFRESH_CPU_MS, 'ms');
  report('warm wall time', perCycle.wallMs, WARM_REFRESH_WALL_MS, 'ms');
  assert.ok(perCycle.readBytes <= WARM_REFRESH_READ_BYTES);
  assert.ok(perCycle.writeBytes <= WARM_REFRESH_WRITE_BYTES);
  assert.ok(perCycle.cpuMs <= WARM_REFRESH_CPU_MS);
  assert.ok(perCycle.wallMs <= WARM_REFRESH_WALL_MS);
});

/** Appends complete lines to a cached transcript and restores it afterwards. */
async function withAppended(file, lines, work) {
  const { size } = await fsp.stat(file);
  try {
    await fsp.appendFile(
      file,
      lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
    );
    return await work();
  } finally {
    await fsp.truncate(file, size);
  }
}

test('a live tick on a Claude chat reads only the appended lines', async () => {
  const counter = countingFs(createNodeReadOnlyFs());
  const key = `claude:${claudeId(0)}`;
  const latest = await readCentralConversation(
    store.config,
    key,
    {},
    counter.fs,
  );
  assert.ok(latest.items.length > 0);
  assert.equal(latest.running, true);
  const appended = [
    {
      type: 'assistant',
      uuid: 'perf-new-1',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Synthetic progress' }],
      },
    },
    {
      type: 'assistant',
      uuid: 'perf-new-2',
      message: {
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_perf',
            name: 'Bash',
            input: { command: 'echo perf' },
          },
        ],
      },
    },
  ];
  await withAppended(transcriptPath(0), appended, async () => {
    const ticks = 20;
    counter.reset();
    let page;
    const run = await measure(async () => {
      for (let n = 0; n < ticks; n += 1)
        page = await readCentralConversation(
          store.config,
          key,
          { after: latest.after },
          counter.fs,
        );
    });
    const tick = { value: page, cpuMs: run.cpuMs / ticks };
    const bytes = counter.bytes / ticks;
    console.log('Live tick, Claude');
    report(
      'bytes through ReadOnlyFs per tick',
      bytes,
      LIVE_TICK_FS_BYTES,
      'bytes',
    );
    report('CPU per tick', tick.cpuMs, LIVE_TICK_CPU_MS, 'ms');
    assert.equal(tick.value.delta, true);
    assert.deepEqual(
      tick.value.items.map((item) => item.id),
      ['perf-new-1', 'toolu_perf'],
    );
    assert.ok(bytes <= LIVE_TICK_FS_BYTES);
    assert.ok(tick.cpuMs <= LIVE_TICK_CPU_MS);
    counter.reset();
    const idle = await readCentralConversation(
      store.config,
      key,
      { after: tick.value.after },
      counter.fs,
    );
    assert.deepEqual(idle.items, []);
    assert.ok(
      counter.calls.every((call) => call.op === 'readText'),
      'An unchanged transcript is not read',
    );
  });
});

test('a live tick on a Codex history thread returns only new rows through the index', async () => {
  const id = threadId(50);
  const key = `codex:${id}`;
  const counter = countingFs(createNodeReadOnlyFs());
  const latest = await readCentralConversation(
    store.config,
    key,
    {},
    counter.fs,
  );
  assert.equal(latest.delta, false);
  assert.equal(latest.after, `u${SHAPE.itemsPerHistoryThread - 1}`);
  const db = new DatabaseSync(store.historyDbPath);
  const insert = db.prepare(
    'INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  try {
    for (let n = 0; n < 3; n += 1) {
      const ordinal = SHAPE.itemsPerHistoryThread + n;
      insert.run(
        id,
        'turn-perf',
        `perf-${n}`,
        ordinal,
        Date.now(),
        JSON.stringify({ type: 'agentMessage', text: `Synthetic ${n}` }),
        'agentMessage',
        ordinal,
      );
    }
    db.close();
    const ticks = 20;
    counter.reset();
    let page;
    const run = await measure(async () => {
      for (let tick = 0; tick < ticks; tick += 1)
        page = await readCentralConversation(
          store.config,
          key,
          { after: latest.after },
          counter.fs,
        );
    });
    console.log('Live tick, Codex history');
    report(
      'process read per tick',
      run.readBytes / ticks,
      LIVE_TICK_PROCESS_READ_BYTES,
      'bytes',
    );
    report('CPU per tick', run.cpuMs / ticks, LIVE_TICK_CPU_MS, 'ms');
    assert.deepEqual(
      page.items.map((item) => item.id),
      ['perf-0', 'perf-1', 'perf-2'],
    );
    assert.equal(counter.bytes, 0, 'No file is read beyond a stat');
    assert.ok(run.readBytes / ticks <= LIVE_TICK_PROCESS_READ_BYTES);
    assert.ok(run.cpuMs / ticks <= LIVE_TICK_CPU_MS);
  } finally {
    const cleanup = new DatabaseSync(store.historyDbPath);
    cleanup
      .prepare(
        "DELETE FROM thread_items WHERE thread_id = ? AND turn_id = 'turn-perf'",
      )
      .run(id);
    cleanup.close();
  }
});

test('memory stays flat over many refreshes and live ticks', async () => {
  const fs = createNodeReadOnlyFs();
  const keys = [
    `claude:${claudeId(0)}`,
    `codex:${threadId(50)}`,
    `codex:${threadId(1)}`,
  ];
  const cursors = new Map();
  const cycle = async () => {
    await snapshot();
    for (const key of keys) {
      const page = await readCentralConversation(
        store.config,
        key,
        cursors.has(key) ? { after: cursors.get(key) } : {},
        fs,
      );
      cursors.set(key, page.after);
    }
  };
  for (let n = 0; n < 20; n += 1) await cycle();
  collectGarbage();
  const settled = process.memoryUsage();
  for (let n = 0; n < MEMORY_CYCLES; n += 1) await cycle();
  collectGarbage();
  const end = process.memoryUsage();
  console.log(
    `Memory over ${MEMORY_CYCLES} refreshes with ${keys.length} live ticks each`,
  );
  report(
    'heap growth',
    Math.max(0, end.heapUsed - settled.heapUsed),
    HEAP_GROWTH_BYTES,
    'bytes',
  );
  report(
    'RSS growth',
    Math.max(0, end.rss - settled.rss),
    RSS_GROWTH_BYTES,
    'bytes',
  );
  assert.ok(end.heapUsed - settled.heapUsed <= HEAP_GROWTH_BYTES);
  assert.ok(end.rss - settled.rss <= RSS_GROWTH_BYTES);
});

/** Starts `scripts/web.mjs` as its own process on the synthetic store. */
async function startServerProcess() {
  const configFile = path.join(store.config.dataDir, 'perf-config.json');
  await fsp.writeFile(configFile, JSON.stringify(store.config));
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL('../scripts/web.mjs', import.meta.url)),
      '--config',
      configFile,
      '--port',
      '0',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
  );
  const [line] = await once(child.stdout.pipe(split()), 'line');
  const { url } = JSON.parse(line);
  return {
    url,
    pid: child.pid,
    stop: async () => {
      child.kill();
      await once(child, 'exit');
    },
  };
}

/** Emits each line of a stream as a `line` event. */
function split() {
  let buffer = '';
  return new Transform({
    readableObjectMode: true,
    transform(chunk, _encoding, done) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) this.emit('line', line);
      done();
    },
  });
}

test('the server process stays small and reads nothing while idle', async () => {
  // A first start fills the transpile cache, as an installation does.
  await (await startServerProcess()).stop();
  const server = await startServerProcess();
  try {
    const post = (body) =>
      fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Origin: server.url, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then((response) => response.json());
    let after;
    for (let n = 0; n < SERVER_CYCLES; n += 1) {
      await (await fetch(`${server.url}/api/snapshot`)).json();
      const page = await post({
        action: 'conversation',
        chatKey: `claude:${claudeId(0)}`,
        ...(after ? { after } : {}),
      });
      after = page.after;
    }
    const busy = processIo(server.pid);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_SECONDS * 1000));
    const settled = processIo(server.pid);
    await new Promise((resolve) => setTimeout(resolve, IDLE_SECONDS * 1000));
    const idle = processIo(server.pid);
    console.log(
      `Server process after ${SERVER_CYCLES} refreshes and live ticks`,
    );
    report('resident memory, busy', busy.rss, SERVER_BUSY_RSS_BYTES, 'bytes');
    report('resident memory, idle', idle.rss, SERVER_IDLE_RSS_BYTES, 'bytes');
    console.log(`Server process idle for ${IDLE_SECONDS} s`);
    report('read', idle.read - settled.read, IDLE_READ_BYTES, 'bytes');
    report('written', idle.write - settled.write, IDLE_READ_BYTES, 'bytes');
    report('CPU', idle.cpuMs - settled.cpuMs, IDLE_CPU_MS, 'ms');
    assert.ok(busy.rss <= SERVER_BUSY_RSS_BYTES);
    assert.ok(idle.rss <= SERVER_IDLE_RSS_BYTES);
    assert.ok(idle.read - settled.read <= IDLE_READ_BYTES);
    assert.ok(idle.write - settled.write <= IDLE_READ_BYTES);
    assert.ok(idle.cpuMs - settled.cpuMs <= IDLE_CPU_MS);
  } finally {
    await server.stop();
  }
});
