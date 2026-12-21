import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadCentralConfig } from './config';
import { chooseOrderRegister } from './orderLocation';
import { orderRows, saveManualOrder, withOrders } from './orderStore';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function folder(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'order-location-'));
  directories.push(directory);
  return directory;
}

function settingsFile(root: string, register?: string): string {
  const file = path.join(root, 'settings.json');
  writeFileSync(
    file,
    JSON.stringify({
      codexHome: root,
      claudeSessionRoots: [root],
      claudeTranscriptRoot: root,
      dataDir: root,
      ...(register === undefined ? {} : { orderRegisterDir: register }),
      relations: [],
      unrelated: 'kept',
    }),
  );
  return file;
}

it('requires the register folder setting and an existing folder', async () => {
  const root = folder();
  await expect(loadCentralConfig(settingsFile(root))).rejects.toThrow(
    /orderRegisterDir/,
  );
  await expect(
    loadCentralConfig(settingsFile(root, path.join(root, 'missing'))),
  ).rejects.toThrow(/saknas/);
  await expect(
    loadCentralConfig(settingsFile(root, root)),
  ).resolves.toMatchObject({ orderRegisterDir: root });
});

it('copies the register to an empty chosen folder, persists the choice and keeps the original', async () => {
  const root = folder();
  const file = settingsFile(root, root);
  const config = await loadCentralConfig(file);
  saveManualOrder(config, { patch: { title: 'Kept', request: 'Kept order' } });
  const target = path.join(root, 'moved');
  mkdirSync(target);
  await expect(chooseOrderRegister(config, target)).resolves.toEqual({
    directory: target,
    copied: true,
  });
  expect(config.orderRegisterDir).toBe(target);
  expect(withOrders(config, orderRows).map((order) => order.title)).toEqual([
    'Kept',
  ]);
  expect(
    withOrders({ orderRegisterDir: root }, orderRows).map(
      (order) => order.title,
    ),
  ).toEqual(['Kept']);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    unknown
  >;
  expect(saved).toMatchObject({ orderRegisterDir: target, unrelated: 'kept' });
  await expect(loadCentralConfig(file)).resolves.toMatchObject({
    orderRegisterDir: target,
  });
});

it('uses an existing register in the chosen folder and refuses a missing folder', async () => {
  const root = folder();
  const config = await loadCentralConfig(settingsFile(root, root));
  saveManualOrder(config, { patch: { title: 'Current', request: 'Current' } });
  const other = path.join(root, 'other');
  mkdirSync(other);
  saveManualOrder(
    { orderRegisterDir: other },
    { patch: { title: 'Existing', request: 'Existing' } },
  );
  await expect(
    chooseOrderRegister(config, path.join(root, 'absent')),
  ).rejects.toThrow(/saknas/);
  expect(config.orderRegisterDir).toBe(root);
  await expect(chooseOrderRegister(config, other)).resolves.toEqual({
    directory: other,
    copied: false,
  });
  expect(withOrders(config, orderRows).map((order) => order.title)).toEqual([
    'Existing',
  ]);
});
