import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CentralConfig } from './config';
import { CentralRequestSchema } from './config';
import { assignedWorkItems } from './assignedWorkItems';

let config: CentralConfig;
const connection = {
  collectionUrl: 'https://ado.example.test/Example%20Collection',
  project: 'Example project',
};
const login = {
  action: 'ado-login' as const,
  connection,
  username: 'EXAMPLE\\operator',
  password: 'invented-test-password',
};
const result = {
  status: 'ready' as const,
  items: [
    {
      id: 67890,
      title: 'Invented task',
      state: 'Active',
      type: 'Task',
      project: connection.project,
    },
  ],
};

beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-ado-test-'));
  config = {
    dataDir: dir,
    orderRegisterDir: dir,
    codexHome: dir,
    claudeSessionRoots: [dir],
    claudeTranscriptRoot: dir,
    relations: [],
  };
});
afterEach(async () => {
  await rm(config.dataDir, { recursive: true, force: true });
});

it('requests configuration before querying an unknown endpoint', async () => {
  const query = vi.fn();
  expect(
    await assignedWorkItems(config, { action: 'assigned-work-items' }, query),
  ).toEqual({ status: 'configuration-required', items: [] });
  expect(query).not.toHaveBeenCalled();
});

it('persists only the endpoint after successful login and reuses the keychain path for later reads', async () => {
  const query = vi.fn().mockResolvedValue(result);
  expect(await assignedWorkItems(config, login, query)).toMatchObject(result);
  expect(query).toHaveBeenLastCalledWith(connection, {
    username: login.username,
    password: login.password,
  });
  expect(
    JSON.parse(
      await readFile(path.join(config.dataDir, 'ado-connection.json'), 'utf8'),
    ),
  ).toEqual(connection);
  await assignedWorkItems(config, { action: 'assigned-work-items' }, query);
  expect(query).toHaveBeenLastCalledWith(connection, undefined);
});

it('retains the configured credential target and rejects credential redirection to a different endpoint', async () => {
  config.ado = {
    ...connection,
    credentialTarget: 'Invented credential target',
  };
  const query = vi.fn().mockResolvedValue(result);
  await assignedWorkItems(config, login, query);
  expect(query).toHaveBeenCalledWith(config.ado, {
    username: login.username,
    password: login.password,
  });
  await expect(
    assignedWorkItems(
      config,
      {
        ...login,
        connection: {
          ...connection,
          collectionUrl: 'https://other.example.test/collection',
        },
      },
      query,
    ),
  ).rejects.toThrow('differs');
  expect(query).toHaveBeenCalledTimes(1);
});

it('failed authentication does not persist a connection or expose secrets in the response', async () => {
  const query = vi.fn().mockRejectedValue(new Error(login.password));
  const response = await assignedWorkItems(config, login, query);
  expect(response.status).toBe('error');
  expect(JSON.stringify(response)).not.toContain(login.password);
  expect(await readdir(config.dataDir)).toEqual([]);
});

it.each([
  'http://ado.example.test/collection',
  'https://user:pass@ado.example.test/collection',
  'https://ado.example.test/collection?redirect=elsewhere',
])('refuses unsafe collection URL %s', (collectionUrl) => {
  expect(
    CentralRequestSchema.safeParse({
      ...login,
      connection: { ...connection, collectionUrl },
    }).success,
  ).toBe(false);
});
