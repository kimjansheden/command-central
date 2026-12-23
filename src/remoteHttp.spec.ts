import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import type { CentralConfig } from './config';
import { startCentralWeb } from './webServer';
import { Refused } from './refused';
import { SoftPhone, SoftTitan } from './__fixtures__/softKeys';

// Synthetic public address of the relay; nothing resolves it.
const PUBLIC_URL = 'https://phone.example.invalid/command-central/';
const ORIGIN = 'https://phone.example.invalid';
const HOST = 'phone.example.invalid';

let temporary: string;
let running: Awaited<ReturnType<typeof startCentralWeb>>;
const execute = vi.fn();
/** The server's clock: the real time until a test sets it. */
let clock: MockInstance<() => number>;

type Reply = { status: number; body: string };

/** Sends one request as the relay delivers it: loopback, public Host. */
function raw(
  server: Server,
  pathname: string,
  options: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<Reply> {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port: address.port,
        path: pathname,
        method: options.method ?? 'GET',
        headers: { Host: HOST, ...options.headers },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.once('end', () =>
          resolve({ status: response.statusCode ?? 0, body }),
        );
      },
    );
    outgoing.once('error', reject);
    outgoing.end(options.body);
  });
}

/** A request signed by `phone`, as the Android app sends it (no Origin header). */
function signed(
  phone: SoftPhone,
  method: 'GET' | 'POST',
  pathname: string,
  value?: unknown,
  extra: Record<string, string> = {},
): Promise<Reply> {
  const body = value === undefined ? '' : JSON.stringify(value);
  return raw(running.remoteServer!, `/${pathname}`, {
    method,
    body,
    headers: {
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      ...phone.headers(method, pathname, body),
      ...extra,
    },
  });
}

async function local(pathname: string, value: unknown): Promise<unknown> {
  const response = await fetch(`${running.url}/${pathname}`, {
    method: 'POST',
    headers: { Origin: running.url, 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  return response.json();
}

/** Pairs a new phone through the computer's code and, by default, approves it there. */
async function pairPhone(
  phone = new SoftPhone(),
  approve = true,
): Promise<SoftPhone> {
  const { code } = (await local('api/remote/pairing', {
    label: 'Testtelefon',
  })) as { code: string };
  const reply = await signed(phone, 'POST', 'api/pair', {
    code,
    publicKey: phone.publicKey,
  });
  expect(reply.status).toBe(200);
  if (approve)
    expect(await local('api/remote/approve', { id: phone.deviceId })).toEqual({
      approved: true,
    });
  return phone;
}

/** Pairs, registers a Titan and logs in: an unlocked phone. */
async function unlockedPhone(): Promise<{
  phone: SoftPhone;
  titan: SoftTitan;
}> {
  const phone = await pairPhone();
  const titan = new SoftTitan({ origin: ORIGIN });
  const creation = await signed(phone, 'POST', 'api/titan/register/options');
  expect(creation.status).toBe(200);
  const registered = await signed(phone, 'POST', 'api/titan/register', {
    response: titan.create(
      JSON.parse(creation.body) as Parameters<SoftTitan['create']>[0],
    ),
  });
  expect(registered.status).toBe(200);
  const request = await signed(phone, 'POST', 'api/titan/login/options');
  const login = await signed(phone, 'POST', 'api/titan/login', {
    response: titan.get(
      JSON.parse(request.body) as Parameters<SoftTitan['get']>[0],
    ),
  });
  expect(login.status).toBe(200);
  return { phone, titan };
}

beforeEach(async () => {
  clock = vi.spyOn(Date, 'now');
  execute.mockReset();
  execute.mockResolvedValue({ ok: true });
  temporary = await mkdtemp(path.join(os.tmpdir(), 'central-remote-http-'));
  const assetsDir = path.join(temporary, 'web');
  await mkdir(path.join(assetsDir, 'assets'), { recursive: true });
  await writeFile(
    path.join(assetsDir, 'index.html'),
    '<title>Synthetic dashboard</title>',
  );
  const config: CentralConfig = {
    dataDir: path.join(temporary, 'data'),
    orderRegisterDir: path.join(temporary, 'data'),
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
    remote: { enabled: true, port: 43124, publicUrl: PUBLIC_URL },
  };
  await mkdir(config.dataDir);
  running = await startCentralWeb(config, {
    port: 0,
    remotePort: 0,
    assetsDir,
    appReleaseDir: path.join(temporary, 'release'),
    execute,
  });
});
afterEach(async () => {
  clock.mockRestore();
  for (const server of [running.server, running.remoteServer]) {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  }
  await rm(temporary, { recursive: true, force: true });
});

it('listens on loopback and answers only the build and a bare health probe unsigned', async () => {
  expect(running.remoteServer?.address()).toMatchObject({
    address: '127.0.0.1',
  });
  const health = await raw(running.remoteServer!, '/api/health', {});
  expect(JSON.parse(health.body)).toEqual({
    service: 'command-central',
    remote: true,
  });
  expect((await raw(running.remoteServer!, '/', {})).status).toBe(200);
  for (const pathname of ['/api/session', '/api/snapshot'])
    expect((await raw(running.remoteServer!, pathname, {})).status).toBe(401);
  expect(execute).not.toHaveBeenCalled();
});

it('lets only an unlocked phone read, reply and organize, as the mobile client', async () => {
  const phone = await pairPhone();
  expect((await signed(phone, 'GET', 'api/snapshot')).status).toBe(423);
  const { phone: unlocked } = await unlockedPhone();
  expect((await signed(unlocked, 'GET', 'api/snapshot')).status).toBe(200);
  const reply = {
    action: 'send',
    requestId: '40000000-0000-4000-8000-000000000002',
    chatKeys: ['claude:local_synthetic'],
    message: 'Syntetiskt svar.',
  };
  expect(
    (
      await signed(unlocked, 'POST', 'api/action', reply, {
        'X-Command-Central-Client': 'dashboard',
      })
    ).status,
  ).toBe(200);
  expect(execute).toHaveBeenLastCalledWith(
    reply,
    expect.objectContaining({
      client: 'mobile',
      trigger: 'command',
    }),
  );
});

it('binds a phone order to its text and recipient and redeems it once', async () => {
  const { phone } = await unlockedPhone();
  const reply = {
    action: 'send',
    requestId: '40000000-0000-4000-8000-000000000099',
    chatKeys: ['claude:local_synthetic'],
    message: 'Synthetic order',
  };
  const target = 'synthetic-native';
  let ticket = '';
  execute.mockImplementation(
    (
      _request,
      origin: {
        issueOperatorOrder?: (target: string, message: string) => string;
      },
    ) => {
      ticket = origin.issueOperatorOrder?.(target, reply.message) ?? '';
      return { ok: true };
    },
  );
  await fetch(`${running.url}/api/action`, {
    method: 'POST',
    headers: {
      Origin: running.url,
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'mobile',
    },
    body: JSON.stringify(reply),
  });
  expect(ticket).toBe('');
  expect((await signed(phone, 'POST', 'api/action', reply)).status).toBe(200);
  expect(ticket).toBeTruthy();
  for (const changed of [
    { target: 'another' },
    { target, digest: '0'.repeat(64) },
  ]) {
    expect(
      await local('api/operator-order/claim', { ticket, ...changed }),
    ).toHaveProperty('error');
  }
  expect(
    (
      await signed(phone, 'POST', 'api/operator-order/claim', {
        ticket,
        target,
      })
    ).status,
  ).toBe(404);
  expect(await local('api/operator-order/claim', { ticket, target })).toEqual({
    message: reply.message,
    userText: reply.message,
    source: 'phone',
  });
  expect(
    await local('api/operator-order/claim', { ticket, target }),
  ).toHaveProperty('error');
});

it('stores a reply attachment only for an unlocked phone', async () => {
  const upload = {
    name: '../synthetic photo.jpg',
    type: 'image/jpeg',
    data: Buffer.from('synthetic-image-bytes').toString('base64'),
  };
  const locked = await pairPhone();
  expect((await signed(locked, 'POST', 'api/attachments', upload)).status).toBe(
    423,
  );
  const { phone } = await unlockedPhone();
  const stored = await signed(phone, 'POST', 'api/attachments', upload);
  expect(stored.status).toBe(200);
  const { id, name } = JSON.parse(stored.body) as { id: string; name: string };
  expect(name).toBe('synthetic photo.jpg');
  expect(
    await readFile(
      path.join(temporary, 'data', 'attachments', id, name),
      'utf8',
    ),
  ).toBe('synthetic-image-bytes');
  expect(
    (await signed(phone, 'POST', 'api/attachments', { name: 'x', data: '' }))
      .status,
  ).toBe(400);
  expect(execute).not.toHaveBeenCalled();
});

it('offers an unlocked phone the recorded app release and its exact bytes', async () => {
  const locked = await pairPhone();
  expect((await signed(locked, 'GET', 'api/app/update')).status).toBe(423);
  const { phone } = await unlockedPhone();
  expect(
    JSON.parse((await signed(phone, 'GET', 'api/app/update')).body),
  ).toEqual({ versionCode: null });
  expect((await signed(phone, 'GET', 'api/app/package')).status).toBe(404);

  // A synthetic package; only its bytes and their digest matter here.
  const bytes = 'synthetic-apk-bytes';
  const release = path.join(temporary, 'release');
  await mkdir(release);
  await writeFile(path.join(release, 'CommandCentral-0.2.0.apk'), bytes);
  const record = {
    versionCode: 2000,
    versionName: '0.2.0',
    file: 'CommandCentral-0.2.0.apk',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.length,
  };
  await writeFile(path.join(release, 'latest.json'), JSON.stringify(record));
  const offered = {
    versionCode: record.versionCode,
    versionName: record.versionName,
    sha256: record.sha256,
    sizeBytes: record.sizeBytes,
  };
  expect(
    JSON.parse((await signed(phone, 'GET', 'api/app/update')).body),
  ).toEqual(offered);
  expect(await signed(phone, 'GET', 'api/app/package')).toEqual({
    status: 200,
    body: bytes,
  });

  // A record that does not match the file on disk offers nothing.
  await writeFile(
    path.join(release, 'latest.json'),
    JSON.stringify({ ...record, sizeBytes: bytes.length + 1 }),
  );
  expect(
    JSON.parse((await signed(phone, 'GET', 'api/app/update')).body),
  ).toEqual({ versionCode: null });
});

it('refuses a forged, replayed, stale, tampered or unknown-key request', async () => {
  const { phone } = await unlockedPhone();
  const stranger = new SoftPhone();
  expect((await signed(stranger, 'GET', 'api/snapshot')).status).toBe(401);

  const headers = phone.headers('GET', 'api/snapshot', '');
  const first = await raw(running.remoteServer!, '/api/snapshot', { headers });
  expect(first.status).toBe(200);
  const replay = await raw(running.remoteServer!, '/api/snapshot', { headers });
  expect(replay.status).toBe(401);

  const stale = phone.headers('GET', 'api/snapshot', '', Date.now() - 120_000);
  expect(
    (await raw(running.remoteServer!, '/api/snapshot', { headers: stale }))
      .status,
  ).toBe(401);

  const body = JSON.stringify({ action: 'snapshot' });
  const tampered = await raw(running.remoteServer!, '/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: 'search', query: 'x' }),
    headers: {
      'Content-Type': 'application/json',
      ...phone.headers('POST', 'api/action', body),
    },
  });
  expect(tampered.status).toBe(401);

  const otherPath = await raw(running.remoteServer!, '/api/action', {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/json',
      ...phone.headers('POST', 'api/snapshot', body),
    },
  });
  expect(otherPath.status).toBe(401);
  expect(execute).toHaveBeenCalledTimes(1);
});

/**
 * Sends `headers` with half of `body`; the returned function sends the rest and gives the reply. An
 * answered probe afterwards means that the server has read the headers.
 */
async function half(
  headers: Record<string, string>,
  body: string,
): Promise<() => Promise<Reply>> {
  const address = running.remoteServer!.address() as AddressInfo;
  const outgoing = httpRequest({
    host: '127.0.0.1',
    port: address.port,
    path: '/api/attachments',
    method: 'POST',
    headers: {
      Host: HOST,
      'Content-Type': 'application/json',
      'Content-Length': String(body.length),
      ...headers,
    },
  });
  const reply = new Promise<Reply>((resolve, reject) => {
    outgoing.once('error', reject);
    outgoing.once('response', (response) => {
      let text = '';
      response.on('data', (chunk: Buffer) => (text += chunk.toString()));
      response.once('end', () =>
        resolve({ status: response.statusCode ?? 0, body: text }),
      );
    });
  });
  const middle = Math.floor(body.length / 2);
  await new Promise<void>((resolve) =>
    outgoing.write(body.slice(0, middle), () => resolve()),
  );
  await raw(running.remoteServer!, '/api/health', {});
  return () => {
    outgoing.end(body.slice(middle));
    return reply;
  };
}

it('stores an attachment that takes minutes to arrive, and no copy of it', async () => {
  const { phone } = await unlockedPhone();
  const body = JSON.stringify({
    name: 'synthetic.txt',
    type: 'text/plain',
    data: Buffer.from('synthetic-bytes').toString('base64'),
  });
  const sent = Date.now();
  const headers = phone.headers('POST', 'api/attachments', body, sent);
  const finish = await half(headers, body);
  // The copy's headers arrive in time, and its body is held back until the nonce is spent.
  clock.mockReturnValue(sent + 59_000);
  const finishCopy = await half(headers, body);
  clock.mockReturnValue(sent + 180_000);
  expect((await finish()).status).toBe(200);
  expect(await finishCopy()).toEqual({
    status: 401,
    body: '{"error":"Not signed"}',
  });
  expect((await (await half(headers, body))()).status).toBe(401);
});

it('keeps a newly paired phone waiting until the computer approves its fingerprint', async () => {
  const phone = await pairPhone(new SoftPhone(), false);
  const status = await signed(phone, 'GET', 'api/session');
  const waiting = JSON.parse(status.body) as {
    approved: boolean;
    fingerprint: string;
  };
  expect(waiting.approved).toBe(false);
  expect(
    (await signed(phone, 'POST', 'api/titan/register/options')).status,
  ).toBe(403);
  expect((await signed(phone, 'GET', 'api/snapshot')).status).toBe(423);
  const listed = (await (await fetch(`${running.url}/api/remote`)).json()) as {
    devices: { fingerprint: string; approved: boolean }[];
  };
  expect(listed.devices).toEqual([
    expect.objectContaining({
      fingerprint: waiting.fingerprint,
      approved: false,
    }),
  ]);
  expect(execute).not.toHaveBeenCalled();
});

it('refuses a pairing attempt with a closed code before checking any signature', async () => {
  const phone = new SoftPhone();
  const reply = await signed(phone, 'POST', 'api/pair', {
    code: 'a'.repeat(48),
    publicKey: phone.publicKey,
  });
  expect(reply.status).toBe(401);
  expect(reply.body).toContain('ogiltig');
});

it('pairs only with a request signed by the key being paired', async () => {
  const { code } = (await local('api/remote/pairing', {
    label: 'Testtelefon',
  })) as { code: string };
  const phone = new SoftPhone();
  const thief = new SoftPhone();
  const stolen = await signed(thief, 'POST', 'api/pair', {
    code,
    publicKey: phone.publicKey,
  });
  expect(stolen.status).toBe(401);
  const own = await signed(phone, 'POST', 'api/pair', {
    code,
    publicKey: phone.publicKey,
  });
  expect(own.status).toBe(200);
});

it('requires an unlocked phone for model catalogs, chat settings and chat creation', async () => {
  const actions = [
    { action: 'provider-models', provider: 'claude' },
    { action: 'chat-settings', chatKey: 'claude:local_synthetic' },
    {
      action: 'create-chat',
      requestId: '40000000-0000-4000-8000-000000000003',
      provider: 'claude',
      // Absolute on every platform, as the request schema requires.
      folder: path.join(os.tmpdir(), 'synthetic-project'),
      prompt: 'Syntetisk',
    },
  ];
  const locked = await pairPhone();
  for (const action of actions)
    expect((await signed(locked, 'POST', 'api/action', action)).status).toBe(
      423,
    );
  const { phone } = await unlockedPhone();
  for (const action of actions) {
    expect((await signed(phone, 'POST', 'api/action', action)).status).toBe(
      200,
    );
    expect(execute).toHaveBeenLastCalledWith(action, {
      client: 'mobile',
      trigger: 'command',
    });
  }
});

it('starts a chat in the folder of a project that an older app names', async () => {
  const { phone } = await unlockedPhone();
  const folder = path.join(os.tmpdir(), 'synthetic-project');
  const projects = [
    { name: 'Synthetic project', folder, codex: true },
    { name: 'Same name', folder: path.join(folder, 'one'), codex: true },
    { name: 'Same name', folder: path.join(folder, 'two'), codex: true },
  ];
  execute.mockImplementation(({ action }: { action: string }) =>
    Promise.resolve(action === 'snapshot' ? { projects } : { ok: true }),
  );
  const creation = {
    action: 'create-chat',
    requestId: '40000000-0000-4000-8000-000000000004',
    provider: 'codex',
    prompt: 'Syntetisk',
  };
  for (const action of [
    { action: 'provider-models', provider: 'codex' },
    creation,
  ]) {
    const named = { ...action, folder: 'Synthetic project' };
    expect((await signed(phone, 'POST', 'api/action', named)).status).toBe(200);
    expect(execute).toHaveBeenLastCalledWith(
      { ...action, folder },
      { client: 'mobile', trigger: 'command' },
    );
  }
  // Nothing is started in a project that is unknown or that shares its name with another.
  for (const name of ['Another project', 'Same name']) {
    const unclear = { ...creation, folder: name };
    expect((await signed(phone, 'POST', 'api/action', unclear)).status).toBe(
      400,
    );
  }
});

it('tells the phone why a chat could not be started', async () => {
  const { phone } = await unlockedPhone();
  execute.mockRejectedValue(new Refused('Syntetiskt skäl'));
  expect(
    await signed(phone, 'POST', 'api/action', {
      action: 'create-chat',
      requestId: '40000000-0000-4000-8000-000000000005',
      provider: 'codex',
      folder: path.join(os.tmpdir(), 'synthetic-project'),
      prompt: 'Syntetisk',
    }),
  ).toEqual({ status: 422, body: '{"error":"Syntetiskt skäl"}' });
});

it('refuses actions reserved for the computer and its pairing controls', async () => {
  const { phone } = await unlockedPhone();
  for (const action of [
    { action: 'open', chatKey: 'claude:local_synthetic' },
    { action: 'set-dashboard-layout', layout: { wrapTitles: true } },
  ])
    expect((await signed(phone, 'POST', 'api/action', action)).status).toBe(
      403,
    );
  for (const pathname of ['api/remote', 'api/remote/pairing'])
    expect(
      (await signed(phone, 'POST', pathname, { label: 'Inkräktare' })).status,
    ).toBe(404);
  expect(execute).not.toHaveBeenCalled();
});

it('lets an unlocked phone archive chats and follow progress, but never delete them', async () => {
  const requestId = '40000000-0000-4000-8000-000000000005';
  const targets = [{ key: 'claude:local_x', title: 'Syntetisk' }];
  const archive = {
    action: 'manage-chats',
    requestId,
    operation: 'archive',
    targets,
  };
  const { phone } = await unlockedPhone();
  for (const action of [archive, { action: 'lifecycle-progress', requestId }])
    expect((await signed(phone, 'POST', 'api/action', action)).status).toBe(
      200,
    );
  execute.mockClear();
  const remove = { ...archive, operation: 'delete', confirmDelete: true };
  expect((await signed(phone, 'POST', 'api/action', remove)).status).toBe(403);
  expect(execute).not.toHaveBeenCalled();
});

it('refuses a wrong host and a foreign origin even when signed', async () => {
  const { phone } = await unlockedPhone();
  const wrongHost = await raw(running.remoteServer!, '/api/snapshot', {
    headers: { ...phone.headers('GET', 'api/snapshot', ''), Host: 'x.invalid' },
  });
  expect(wrongHost.status).toBe(403);
  const foreign = await signed(phone, 'GET', 'api/snapshot', undefined, {
    Origin: 'https://synthetic.invalid',
  });
  expect(foreign.status).toBe(403);
  expect(execute).not.toHaveBeenCalled();
});

it('routes path tricks to no API', async () => {
  const { phone } = await unlockedPhone();
  for (const pathname of [
    '//api/snapshot',
    '/API/snapshot',
    '/api/%2e%2e/remote',
    '/api%2Fsnapshot',
  ]) {
    const reply = await raw(running.remoteServer!, pathname, {
      headers: phone.headers('GET', pathname.slice(1), ''),
    });
    expect([401, 404]).toContain(reply.status);
  }
  expect(execute).not.toHaveBeenCalled();
});

it('locks the phone, and the computer can unpair it or remove its Titan', async () => {
  const { phone, titan } = await unlockedPhone();
  expect((await signed(phone, 'POST', 'api/lock')).status).toBe(200);
  expect((await signed(phone, 'GET', 'api/snapshot')).status).toBe(423);

  const listed = (await (await fetch(`${running.url}/api/remote`)).json()) as {
    devices: { id: string }[];
    titans: { id: string }[];
  };
  expect(listed.devices.map((device) => device.id)).toEqual([phone.deviceId]);
  expect(listed.titans.map((item) => item.id)).toEqual([titan.id]);
  expect(await local('api/remote/remove-titan', { id: titan.id })).toEqual({
    removed: true,
  });
  expect(await local('api/remote/revoke', { id: phone.deviceId })).toEqual({
    revoked: true,
  });
  expect((await signed(phone, 'GET', 'api/session')).status).toBe(401);
});

it('keeps the computer’s dashboard up and the phone path closed when the state is unreadable', async () => {
  const dataDir = path.join(temporary, 'broken');
  await mkdir(dataDir);
  await writeFile(path.join(dataDir, 'remote-access.json'), '{broken');
  const broken = await startCentralWeb(
    {
      dataDir,
      orderRegisterDir: dataDir,
      codexHome: temporary,
      claudeSessionRoots: [temporary],
      claudeTranscriptRoot: temporary,
      relations: [],
      remote: { enabled: true, port: 43124, publicUrl: PUBLIC_URL },
    },
    {
      port: 0,
      remotePort: 0,
      assetsDir: path.join(temporary, 'web'),
      execute,
    },
  );
  try {
    expect(broken.remoteServer).toBeUndefined();
    const state = (await (await fetch(`${broken.url}/api/remote`)).json()) as {
      enabled: boolean;
      unavailable?: string;
    };
    expect(state.enabled).toBe(true);
    expect(state.unavailable).toContain('remote-access.json');
  } finally {
    broken.server.closeAllConnections();
    await new Promise<void>((resolve) => broken.server.close(() => resolve()));
  }
});
