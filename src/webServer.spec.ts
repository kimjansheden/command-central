import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer, request as httpRequest } from 'node:http';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig, CentralRequest } from './config';
import { startCentralWeb } from './webServer';
import { centralWebAddress, requestCentralWeb } from './webClient';
import { Refused } from './refused';

let temporary: string;
let config: CentralConfig;
let running: Awaited<ReturnType<typeof startCentralWeb>>;
const execute = vi.fn();

beforeEach(async () => {
  execute.mockReset();
  execute.mockResolvedValue({ ok: true });
  temporary = await mkdtemp(path.join(os.tmpdir(), 'central-http-test-'));
  const assetsDir = path.join(temporary, 'web');
  await mkdir(path.join(assetsDir, 'assets'), { recursive: true });
  await writeFile(
    path.join(assetsDir, 'index.html'),
    '<title>Synthetic dashboard</title>',
  );
  await writeFile(
    path.join(assetsDir, 'assets/app.js'),
    '// Synthetic script.',
  );
  config = {
    dataDir: path.join(temporary, 'data'),
    orderRegisterDir: path.join(temporary, 'data'),
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
  };
  await mkdir(config.dataDir);
  running = await startCentralWeb(config, { port: 0, assetsDir, execute });
});
afterEach(async () => {
  running.server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    running.server.close((error) => (error ? reject(error) : resolve())),
  );
  const cleanup = path.resolve(temporary);
  expect(path.dirname(cleanup)).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(cleanup).startsWith('central-http-test-')).toBe(true);
  await rm(cleanup, { recursive: true, force: true });
});

it('refuses a missing data directory without recreating it', async () => {
  const missing = path.join(temporary, 'missing-store');
  await expect(
    startCentralWeb(
      { ...config, dataDir: missing },
      {
        port: 0,
        assetsDir: path.join(temporary, 'web'),
        execute,
      },
    ),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(execute).not.toHaveBeenCalled();
});

it('reports the configured data location without reading provider stores', async () => {
  const response = await fetch(`${running.url}/api/health`);
  expect(await response.json()).toMatchObject({
    dataDirectory: config.dataDir,
  });
  expect(execute).not.toHaveBeenCalled();
});

it('serves the dashboard on loopback and executes no action for page and asset reads', async () => {
  const page = await fetch(running.url);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('Synthetic dashboard');
  expect(page.headers.get('content-security-policy')).toContain(
    "default-src 'self'",
  );
  expect(page.headers.get('cache-control')).toBe('no-store');
  expect((await fetch(`${running.url}/assets/app.js`)).status).toBe(200);
  expect((await fetch(`${running.url}/config.example.json`)).status).toBe(404);
  expect(execute).not.toHaveBeenCalled();
  expect(running.server.address()).toMatchObject({ address: '127.0.0.1' });
});

it('keeps a matching dashboard and assets available while build files are replaced', async () => {
  await writeFile(
    path.join(temporary, 'web/index.html'),
    '<script src="/assets/rebuilt.js"></script>',
  );
  await rm(path.join(temporary, 'web/assets/app.js'));
  expect(await (await fetch(running.url)).text()).toContain(
    'Synthetic dashboard',
  );
  expect(await (await fetch(`${running.url}/assets/app.js`)).text()).toBe(
    '// Synthetic script.',
  );
  expect((await fetch(`${running.url}/assets/rebuilt.js`)).status).toBe(404);
});

it('routes only valid same-origin actions and preserves the exact Unicode message', async () => {
  const action = {
    action: 'send',
    requestId: '40000000-0000-4000-8000-000000000001',
    chatKeys: ['claude:local_synthetic'],
    message: 'Syntetiskt: Å, ä och ö.',
  };
  const response = await fetch(`${running.url}/api/action`, {
    method: 'POST',
    headers: { Origin: running.url, 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  });
  expect(response.status).toBe(200);
  expect(execute).toHaveBeenCalledExactlyOnceWith(action, {
    client: 'unknown',
    trigger: 'command',
  });
});

it('issues a target and text bound operator order only for the local dashboard send route', async () => {
  const action = {
    action: 'send',
    requestId: '40000000-0000-4000-8000-000000000002',
    chatKeys: ['claude:local_synthetic'],
    message: 'Syntetisk instruktion',
  };
  const post = (client: string) =>
    fetch(`${running.url}/api/action`, {
      method: 'POST',
      headers: {
        Origin: running.url,
        'Content-Type': 'application/json',
        'X-Command-Central-Client': client,
      },
      body: JSON.stringify(action),
    });
  await post('agent');
  expect(execute.mock.calls.at(-1)?.[1]).not.toHaveProperty(
    'issueOperatorOrder',
  );
  await post('dashboard');
  const origin = execute.mock.calls.at(-1)?.[1] as {
    issueOperatorOrder: (target: string, message: string) => string;
  };
  const ticket = origin.issueOperatorOrder('synthetic-target', action.message);
  const claim = (target: string, digest?: string) =>
    fetch(`${running.url}/api/operator-order/claim`, {
      method: 'POST',
      headers: { Origin: running.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket, target, digest }),
    });
  expect((await claim('other-target')).status).toBe(404);
  expect((await claim('synthetic-target', '0'.repeat(64))).status).toBe(404);
  expect(await (await claim('synthetic-target')).json()).toEqual({
    message: action.message,
    userText: action.message,
    source: 'dashboard',
  });
  expect((await claim('synthetic-target')).status).toBe(404);
});

it('rejects cross-site writes, missing origins, forged hosts and form bodies before dispatch', async () => {
  const options = {
    method: 'POST',
    body: '{}',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://synthetic.invalid',
    },
  };
  expect((await fetch(`${running.url}/api/action`, options)).status).toBe(403);
  expect(
    (
      await fetch(`${running.url}/api/action`, {
        ...options,
        headers: { 'Content-Type': 'application/json' },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await fetch(`${running.url}/api/action`, {
        ...options,
        headers: { Origin: running.url, 'Content-Type': 'text/plain' },
      })
    ).status,
  ).toBe(415);
  const forgedHostStatus = await new Promise<number | undefined>(
    (resolve, reject) => {
      const outgoing = httpRequest(
        `${running.url}/api/snapshot`,
        { headers: { Host: 'synthetic.invalid' } },
        (response) => {
          response.resume();
          response.once('end', () => resolve(response.statusCode));
        },
      );
      outgoing.once('error', reject);
      outgoing.end();
    },
  );
  expect(forgedHostStatus).toBe(403);
  expect(execute).not.toHaveBeenCalled();
});

it('rejects malformed or arbitrary commands and never exposes backend exceptions', async () => {
  const headers = { Origin: running.url, 'Content-Type': 'application/json' };
  expect(
    (
      await fetch(`${running.url}/api/action`, {
        method: 'POST',
        headers,
        body: '{',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await fetch(`${running.url}/api/action`, {
        method: 'POST',
        headers,
        body: '{"action":"execute-shell"}',
      })
    ).status,
  ).toBe(400);
  execute.mockRejectedValue(new Error('PRIVATE synthetic exception'));
  const response = await fetch(`${running.url}/api/snapshot`);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('PRIVATE');
});

it('lets the optional plugin client use the same verified server and command contract', async () => {
  expect(await centralWebAddress(config)).toBe(running.url);
  await requestCentralWeb(config, { action: 'snapshot' });
  await requestCentralWeb(config, {
    action: 'delete-group',
    id: 'personal:synthetic',
  });
  expect(execute.mock.calls.map((call) => call[0] as unknown)).toEqual([
    { action: 'snapshot' },
    { action: 'delete-group', id: 'personal:synthetic' },
  ]);
});

it('tells a client why a start was refused, and nothing about any other failure', async () => {
  const create = {
    action: 'create-chat' as const,
    requestId: '10000000-0000-4000-8000-000000000001',
    provider: 'codex' as const,
    folder: config.dataDir,
    prompt: 'Synthetic assignment',
  };
  execute.mockRejectedValueOnce(new Refused('Synthetic reason'));
  await expect(requestCentralWeb(config, create)).rejects.toThrow(
    'Synthetic reason',
  );
  execute.mockRejectedValueOnce(new Error('PRIVATE synthetic exception'));
  await expect(requestCentralWeb(config, create)).rejects.toThrow(
    'Command Central server request failed',
  );
});

it('forwards declared client and gesture metadata through the same HTTP action boundary', async () => {
  const action = {
    action: 'move-chats',
    groupId: null,
    chatKeys: ['claude:local_synthetic'],
  };
  const response = await fetch(`${running.url}/api/action`, {
    method: 'POST',
    headers: {
      Origin: running.url,
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'dashboard',
      'X-Command-Central-Trigger': 'drag-drop',
    },
    body: JSON.stringify(action),
  });
  expect(response.status).toBe(200);
  expect(execute).toHaveBeenCalledExactlyOnceWith(action, {
    client: 'dashboard',
    trigger: 'drag-drop',
  });
});

it('keeps snapshots available while an independent provider catalog read is pending', async () => {
  let release = () => {};
  const held = new Promise((resolve) => {
    release = () => resolve({ models: [] });
  });
  execute.mockImplementation((request: { action: string }) =>
    request.action === 'provider-models' ? held : { ok: true },
  );
  const metadata = fetch(`${running.url}/api/action`, {
    method: 'POST',
    headers: { Origin: running.url, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'provider-models', provider: 'codex' }),
  });
  await vi.waitFor(() => expect(execute).toHaveBeenCalled());
  let snapshotReady = false;
  const snapshot = fetch(`${running.url}/api/snapshot`).then((response) => {
    snapshotReady = response.ok;
  });
  try {
    await vi.waitFor(() => expect(snapshotReady).toBe(true));
  } finally {
    release();
    await Promise.all([metadata, snapshot]);
  }
});

it('shares one list read among those who wait behind an action, and shows what each later action changed', async () => {
  let changes = 0;
  let held = Promise.resolve();
  let release = () => {};
  const hold = () => {
    held = new Promise((resolve) => {
      release = resolve;
    });
  };
  execute.mockImplementation(async ({ action }: { action: string }) => {
    const seen = changes;
    await held;
    if (action === 'snapshot') return { changes: seen };
    changes += 1;
    return { ok: true };
  });
  let received = 0;
  running.server.on('request', () => (received += 1));
  /** Sends a request and returns once it has its place in the server's queue. */
  const queue = async (path: string, init?: RequestInit) => {
    const before = received;
    const answer = fetch(`${running.url}${path}`, init).then(
      (response) => response.json() as Promise<unknown>,
    );
    await vi.waitFor(() => expect(received).toBeGreaterThan(before));
    await fetch(`${running.url}/api/health`);
    return { answer };
  };
  const read = () => queue('/api/snapshot');
  const change = () =>
    queue('/api/action', {
      method: 'POST',
      headers: { Origin: running.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete-group', id: 'synthetic' }),
    });

  hold();
  await change();
  const waiting = [await read(), await read(), await read()];
  release();
  for (const { answer } of waiting)
    expect(await answer).toMatchObject({ changes: 1 });
  expect(execute.mock.calls.map(([request]) => request as unknown)).toEqual([
    { action: 'delete-group', id: 'synthetic' },
    { action: 'snapshot' },
  ]);

  // A read that has begun cannot tell of the action behind it.
  hold();
  const begun = await read();
  await change();
  const later = await read();
  release();
  expect(await begun.answer).toMatchObject({ changes: 1 });
  expect(await later.answer).toMatchObject({ changes: 2 });
});

it('reads a conversation page while a snapshot read is still pending', async () => {
  let release = () => {};
  const held = new Promise((resolve) => {
    release = () => resolve({ chats: [] });
  });
  execute.mockImplementation((request: { action: string }) =>
    request.action === 'snapshot' ? held : { messages: [], before: null },
  );
  const snapshot = fetch(`${running.url}/api/snapshot`);
  await vi.waitFor(() => expect(execute).toHaveBeenCalled());
  try {
    const page = await fetch(`${running.url}/api/action`, {
      method: 'POST',
      headers: { Origin: running.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'conversation',
        chatKey: 'codex:50000000-0000-4000-8000-000000000001',
        before: 'o20',
      }),
    });
    expect(await page.json()).toEqual({ messages: [], before: null });
  } finally {
    release();
    await snapshot;
  }
});

it.each<CentralRequest>([
  { action: 'open', chatKey: 'codex:10000000-0000-4000-8000-000000000001' },
  {
    action: 'chat-settings',
    chatKey: 'codex:10000000-0000-4000-8000-000000000001',
  },
  {
    action: 'lifecycle-progress',
    requestId: '10000000-0000-4000-8000-000000000002',
  },
])('$action bypasses a pending snapshot in the HTTP queue', async (request) => {
  let release!: () => void;
  let onEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    onEntered = resolve;
  });
  execute.mockImplementation(async (request: CentralRequest) => {
    if (request.action === 'snapshot') {
      onEntered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return { ok: true };
  });
  const snapshot = fetch(`${running.url}/api/snapshot`);
  await entered;
  try {
    const response = await fetch(`${running.url}/api/action`, {
      method: 'POST',
      headers: { Origin: running.url, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(5000),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  } finally {
    release();
    await snapshot;
  }
});

it('refuses a conversation cursor that is not a page cursor', async () => {
  const response = await fetch(`${running.url}/api/action`, {
    method: 'POST',
    headers: { Origin: running.url, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'conversation',
      chatKey: 'codex:50000000-0000-4000-8000-000000000001',
      before: '../x',
    }),
  });
  expect(response.status).toBe(400);
  expect(execute).not.toHaveBeenCalled();
});

it('refuses an external or differently configured server record', async () => {
  const file = path.join(config.dataDir, 'web-server.json');
  const original = JSON.parse(await readFile(file, 'utf8')) as Record<
    string,
    unknown
  >;
  await writeFile(
    file,
    JSON.stringify({ ...original, url: 'https://synthetic.invalid' }),
  );
  await expect(centralWebAddress(config)).rejects.toThrow(
    'Invalid local server address',
  );
  await writeFile(
    file,
    JSON.stringify({ ...original, configDigest: 'synthetic-other-config' }),
  );
  await expect(centralWebAddress(config)).rejects.toThrow(
    'Different server configuration',
  );
});

it('releases its listening port if the server address cannot be saved', async () => {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (!address || typeof address === 'string')
    throw new Error('Test address required');
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const blockedDataDir = path.join(temporary, 'blocked-data');
  await writeFile(blockedDataDir, 'Synthetic file obstructs data directory');
  await expect(
    startCentralWeb(
      { ...config, dataDir: blockedDataDir },
      {
        port,
        assetsDir: path.join(temporary, 'web'),
        execute,
      },
    ),
  ).rejects.toThrow();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    expect(probe.listening).toBe(true);
  } finally {
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  }
});
