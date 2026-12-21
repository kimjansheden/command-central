import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { createCodexFixture } =
  await import('../chat-core/main/sources/__fixtures__/codexFixture.ts');
const { writeClaudeSession } =
  await import('../chat-core/main/sources/__fixtures__/claudeFixture.ts');
const exec = promisify(execFile);
const environment = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' };
delete environment.NODE_PATH;

/** Executes the same Node/npm runtime in the isolated copy, preserving actionable failure output. */
async function npm(cwd, ...args) {
  assert.ok(process.env.npm_execpath, 'Run through npm run test:standalone');
  try {
    await exec(process.execPath, [process.env.npm_execpath, ...args], {
      cwd,
      env: environment,
      windowsHide: true,
      timeout: 240000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(
      `npm ${args.join(' ')} failed\n${error.stdout}\n${error.stderr}`,
      { cause: error },
    );
  }
}

/** Creates invented source records outside the copied package, with no access to real chats. */
async function sourceConfig(temporary) {
  const config = {
    dataDir: path.join(temporary, 'data'),
    orderRegisterDir: path.join(temporary, 'data'),
    codexHome: path.join(temporary, 'codex'),
    claudeSessionRoots: [path.join(temporary, 'claude')],
    claudeTranscriptRoot: path.join(temporary, 'transcripts'),
    relations: [],
  };
  await mkdir(config.claudeTranscriptRoot);
  await mkdir(config.dataDir);
  const database = await createCodexFixture(config.codexHome, {
    hostKey: `local:${config.codexHome}`,
    threads: [
      {
        id: '10000000-0000-4000-8000-000000000001',
        title: 'Synthetic Codex task',
        updatedAtMs: 1000,
      },
    ],
  });
  database.close();
  await writeClaudeSession(config.claudeSessionRoots[0], {
    sessionId: 'local_synthetic',
    title: 'Synthetic Claude task',
    lastActivityAt: 1000,
  });
  const file = path.join(temporary, 'config.json');
  await writeFile(file, JSON.stringify(config));
  return file;
}

/** Starts the production CLI from the copied package and observes its first startup record. */
async function startServer(cwd, configFile) {
  const child = spawn(
    process.execPath,
    ['scripts/web.mjs', '--config', configFile, '--port', '0'],
    {
      cwd,
      env: environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let errors = '';
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const lines = createInterface({ input: child.stdout });
  const controller = new AbortController();
  const exited = () => controller.abort();
  child.once('exit', exited);
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const [line] = await once(lines, 'line', { signal: controller.signal });
    const { url } = JSON.parse(line);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    return { child, url };
  } catch (error) {
    await stopServer({ child });
    throw new Error(`Standalone server failed to start: ${errors}`, {
      cause: error,
    });
  } finally {
    clearTimeout(timeout);
    child.off('exit', exited);
    lines.close();
  }
}

/** Terminates only the child created by this test and waits before removing its files. */
async function stopServer(server) {
  if (
    !server ||
    server.child.exitCode !== null ||
    server.child.signalCode !== null
  )
    return;
  const exited = once(server.child, 'exit');
  server.child.kill();
  await exited;
}

/** Reads the production API and fails on non-JSON or unsuccessful responses. */
async function api(url, endpoint, request) {
  const response = await fetch(
    `${url}/api/${endpoint}`,
    request && {
      method: 'POST',
      headers: { Origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    },
  );
  assert.equal(response.status, 200);
  return response.json();
}

test(
  'the package installs, builds and serves source adapters with synthetic stores',
  { timeout: 600000 },
  async () => {
    const temporary = await mkdtemp(
      path.join(os.tmpdir(), 'central-standalone-'),
    );
    const cwd = path.join(temporary, 'command-central');
    let server;
    try {
      const excluded = new Set([
        'node_modules',
        'dist',
        '.sites-runtime',
        '.git',
        'tsconfig.json',
      ]);
      await cp(fileURLToPath(new URL('../', import.meta.url)), cwd, {
        recursive: true,
        filter: (source) =>
          !excluded.has(path.basename(source)) &&
          !source.replaceAll('\\', '/').endsWith('/.claude-plugin/types'),
      });
      await npm(cwd, 'ci');
      await npm(cwd, 'run', 'check');
      await npm(cwd, 'run', 'build:web');
      await npm(cwd, 'prune', '--omit=dev', '--ignore-scripts');
      const configFile = await sourceConfig(temporary);
      server = await startServer(cwd, configFile);
      assert.equal(
        (await api(server.url, 'health')).service,
        'command-central',
      );
      const snapshot = await api(server.url, 'snapshot');
      assert.equal(snapshot.chats.length, 2);
      assert.ok(snapshot.sources.every((source) => source.ok));
      assert.deepEqual(snapshot.chats.map((chat) => chat.title).sort(), [
        'Synthetic Claude task',
        'Synthetic Codex task',
      ]);
      assert.equal((await fetch(server.url)).status, 200);
      const key = snapshot.chats[0].key;
      await api(server.url, 'action', {
        action: 'save-group',
        group: {
          id: 'synthetic-family',
          name: 'Synthetic family',
          chatKeys: [key],
        },
      });
      await api(server.url, 'action', {
        action: 'tag-chats',
        mode: 'add',
        chatKeys: [key],
        tags: ['Synthetic tag'],
      });
      await stopServer(server);
      server = await startServer(cwd, configFile);
      const restored = await api(server.url, 'snapshot');
      assert.deepEqual(restored.groups, [
        { id: 'synthetic-family', name: 'Synthetic family', chatKeys: [key] },
      ]);
      assert.deepEqual(restored.tags, ['Synthetic tag']);
      assert.deepEqual(restored.chatTags[key], ['synthetic tag']);
    } finally {
      await stopServer(server);
      assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
      assert.ok(path.basename(temporary).startsWith('central-standalone-'));
      await rm(temporary, { recursive: true, force: true });
    }
  },
);
