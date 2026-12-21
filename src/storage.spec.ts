import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CentralConfig } from './config';
import {
  readCentralGroups,
  withCentralLock,
  writeCentralJson,
} from './storage';

let config: CentralConfig;
beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-storage-test-'));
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

it('fails closed on corrupt group storage without replacing its contents', async () => {
  const file = path.join(config.dataDir, 'groups.json');
  await writeFile(file, 'not JSON');
  await expect(readCentralGroups(config)).rejects.toThrow('preserved');
  expect(await readFile(file, 'utf8')).toBe('not JSON');
});

it('does not recreate a data directory removed while the server is running', async () => {
  await rm(config.dataDir, { recursive: true });
  let called = false;
  await expect(
    withCentralLock(config, () => {
      called = true;
      return Promise.resolve();
    }),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(called).toBe(false);
  await expect(stat(config.dataDir)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('serializes concurrent clients and releases the lock after a failed operation', async () => {
  await withCentralLock(config, async () => {
    await expect(
      withCentralLock(config, () => Promise.resolve(true)),
    ).rejects.toMatchObject({ code: 'EEXIST' });
  });
  await expect(
    withCentralLock(config, () =>
      Promise.reject(new Error('synthetic failure')),
    ),
  ).rejects.toThrow('synthetic failure');
  await expect(
    withCentralLock(config, () => Promise.resolve(true)),
  ).resolves.toBe(true);
});

it('preserves source-qualified group keys through a storage round trip', async () => {
  const groups = [
    {
      id: 'personal:synthetic',
      name: 'Two projects',
      chatKeys: [
        'codex:10000000-0000-4000-8000-000000000001',
        'claude:local_synthetic',
      ],
    },
  ];
  await withCentralLock(config, () =>
    writeCentralJson(config, 'groups.json', groups),
  );
  expect(await readCentralGroups(config)).toEqual(groups);
});
