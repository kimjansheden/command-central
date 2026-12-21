import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { startCentralWeb } = await import('../src/webServer.ts');
const { readFamilies, changeFamilies } = await import('../src/families.ts');
const { readTags, changeTags } = await import('../src/tags.ts');

/** The provider variables that identify a calling chat; each test sets exactly the ones it needs. */
const IDENTITY = [
  'COMMAND_CHAIN_SESSION_ID',
  'CODEX_THREAD_ID',
  'CLAUDE_CODE_SESSION_ID',
];

/** Exercises the installed agent adapter through actual stdin/stdout and the loopback HTTP API. */
function agent(configFile, request, identity = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !IDENTITY.includes(name)),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('../scripts/agent.mjs', import.meta.url)),
        '--config',
        configFile,
      ],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...env, ...identity },
      },
    );
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, value: JSON.parse(output) }));
    child.stdin.end(JSON.stringify(request));
  });
}

test('the agent reads and organizes the shared server but cannot send chat messages', async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-agent-test-'),
  );
  const assetsDir = path.join(temporary, 'web');
  await mkdir(path.join(assetsDir, 'assets'), { recursive: true });
  await writeFile(
    path.join(assetsDir, 'index.html'),
    '<title>Synthetic</title>',
  );
  // Synthetic identity guard validates the adapter contract without a Desktop installation.
  const bridgeRoot = path.join(temporary, 'bridge');
  await mkdir(path.join(bridgeRoot, 'scripts'), { recursive: true });
  await writeFile(
    path.join(bridgeRoot, 'scripts', 'bridge_roles.mjs'),
    `export function assertSenderRole(sender, role) {
      if (sender !== 'command-central.operator' || role !== 'Commander-in-Chief')
        throw new Error('Unexpected synthetic identity');
    }`,
  );
  const config = {
    dataDir: temporary,
    orderRegisterDir: temporary,
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
    bridgeRoot,
  };
  const commands = [];
  const running = await startCentralWeb(config, {
    port: 0,
    assetsDir,
    execute: async (request) => {
      commands.push(request);
      if (request.action === 'orders') return { reported: true };
      if (request.action === 'create-tag' || request.action === 'tag-chats')
        return changeTags(config, request);
      const groups = await readFamilies(config, []);
      if (request.action === 'snapshot')
        return {
          readAtMs: 1000,
          chats: [],
          groups,
          receipts: [],
          sources: [],
          ...(await readTags(config)),
        };
      return changeFamilies(config, request);
    },
  });
  try {
    const file = path.join(temporary, 'config.json');
    await writeFile(file, JSON.stringify(config));
    const key = 'codex:10000000-0000-4000-8000-000000000001';
    const created = await agent(file, {
      action: 'save-group',
      group: {
        id: 'synthetic-family',
        name: 'Synthetic family',
        chatKeys: [key],
      },
    });
    assert.equal(created.code, 0);
    const tagged = await agent(file, {
      action: 'tag-chats',
      mode: 'add',
      chatKeys: [key],
      tags: ['Planning', 'Review'],
    });
    assert.equal(tagged.code, 0);
    const snapshot = await agent(file, { action: 'snapshot' });
    assert.deepEqual(snapshot.value.tags, ['Planning', 'Review']);
    assert.deepEqual(snapshot.value.chatTags[key], ['planning', 'review']);
    assert.deepEqual(snapshot.value.groups, [
      { id: 'synthetic-family', name: 'Synthetic family', chatKeys: [key] },
    ]);
    const denied = await agent(file, {
      action: 'send',
      requestId: crypto.randomUUID(),
      chatKeys: [key],
      message: 'Synthetic forbidden message',
    });
    assert.equal(denied.code, 1);
    const reminder = await agent(file, {
      action: 'orders',
      command: {
        kind: 'remind',
        requestId: crypto.randomUUID(),
        ownerKey: key,
      },
    });
    assert.equal(reminder.code, 1);
    assert.ok(commands.every((request) => request.action !== 'orders'));
    assert.ok(commands.every((request) => request.action !== 'send'));
    // A chat reports on its own orders without the operator role; its identity comes from its
    // provider's environment and replaces any reporter named in the request.
    const report = {
      action: 'orders',
      command: {
        kind: 'report',
        reporter: 'codex:someone-else',
        orders: [
          {
            id: '50000000-0000-4000-8000-000000000001',
            state: 'delivered',
          },
        ],
      },
    };
    const anonymous = await agent(file, report);
    assert.equal(anonymous.code, 1);
    assert.match(anonymous.value.detail, /chat that does the work/);
    const reported = await agent(file, report, {
      CODEX_THREAD_ID: '10000000-0000-4000-8000-000000000001',
    });
    assert.equal(reported.code, 0);
    assert.deepEqual(reported.value, { reported: true });
    assert.equal(
      commands.find((request) => request.action === 'orders')?.command.reporter,
      '10000000-0000-4000-8000-000000000001',
    );
    assert.equal((await fetch(`${running.url}/api/snapshot`)).status, 200);
  } finally {
    running.server.closeAllConnections();
    await new Promise((resolve) => running.server.close(resolve));
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('central-agent-test-'));
    await rm(temporary, { recursive: true, force: true });
  }
});
