import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { verifyDataDirectory } from '../electron/dataDirectory.mjs';

// Names and contents are invented; every filesystem mutation stays in the temporary root.
test('the desktop requires an explicit matching machine selection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'central-data-choice-'));
  try {
    const config = { dataDir: root };
    await verifyDataDirectory({ dataDir: root }, config);
    for (const client of [
      {},
      { dataDir: 'relative' },
      { dataDir: path.join(root, 'other') },
    ])
      await assert.rejects(
        verifyDataDirectory(client, config),
        /DataDirectory/,
      );
    await assert.rejects(
      verifyDataDirectory({ dataDir: root }, { dataDir: 'relative' }),
      /DataDirectory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the desktop refuses a missing or invalid store without creating it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'central-data-choice-'));
  try {
    const missing = path.join(root, 'missing');
    await assert.rejects(
      verifyDataDirectory({ dataDir: missing }, { dataDir: missing }),
      /saknas/,
    );
    await assert.rejects(stat(missing), { code: 'ENOENT' });
    const file = path.join(root, 'file');
    await writeFile(file, 'Synthetic file');
    await assert.rejects(
      verifyDataDirectory({ dataDir: file }, { dataDir: file }),
      /ingen katalog/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  'the installer rejects absent, relative, mismatched or missing data choices before writing',
  { skip: process.platform !== 'win32' },
  async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), 'central-installer-choice-'),
    );
    const installer = fileURLToPath(
      new URL('../scripts/install-desktop.ps1', import.meta.url),
    );
    const powershell = path.join(
      process.env.SystemRoot,
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    );
    const configFile = path.join(root, 'server.json');
    const installRoot = path.join(root, 'installed');
    try {
      for (const selection of [
        null,
        'relative',
        path.join(root, 'other'),
        path.join(root, 'missing'),
      ]) {
        await writeFile(
          configFile,
          JSON.stringify({
            dataDir: selection?.endsWith('missing') ? selection : root,
            orderRegisterDir: selection?.endsWith('missing') ? selection : root,
          }),
        );
        const args = [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          installer,
          '-ConfigFile',
          configFile,
          '-Node',
          process.execPath,
          '-InstallDirectory',
          installRoot,
        ];
        if (selection !== null) args.push('-DataDirectory', selection);
        const result = spawnSync(powershell, args, {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15000,
          env: { ...process.env, LOCALAPPDATA: root },
        });
        assert.notEqual(result.status, 0);
        assert.equal(result.error, undefined);
        await assert.rejects(stat(installRoot), { code: 'ENOENT' });
        await assert.rejects(stat(path.join(root, 'CommandCentral')), {
          code: 'ENOENT',
        });
        await assert.rejects(stat(path.join(root, 'missing')), {
          code: 'ENOENT',
        });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
