import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, unlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

/** Runs a real maintenance CLI against isolated storage and returns its exit status and JSON output. */
async function maintenance(configFile) {
  const child = spawn(
    process.execPath,
    ['scripts/restart-server.mjs', '--config', configFile],
    {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const [code] = await once(child, 'exit');
  return { code, stdout, stderr };
}

/** Waits for a server that belongs to this test to write its descriptor. */
async function descriptor(directory, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(child.exitCode, null, 'Test server must remain alive');
    try {
      return JSON.parse(
        await readFile(path.join(directory, 'web-server.json'), 'utf8'),
      );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail('Test server did not start');
}

test(
  'maintenance respects active mutations, replaces only its server and recovers a dead descriptor',
  { skip: process.platform !== 'win32' },
  async () => {
    const temporary = await mkdtemp(
      path.join(os.tmpdir(), 'central-restart-test-'),
    );
    const configFile = path.join(temporary, 'config.json');
    await writeFile(
      configFile,
      JSON.stringify({
        dataDir: temporary,
        orderRegisterDir: temporary,
        codexHome: temporary,
        claudeSessionRoots: [temporary],
        claudeTranscriptRoot: temporary,
        relations: [],
      }),
    );
    const groups =
      '[{"id":"synthetic-family","name":"Synthetic family","chatKeys":["codex:synthetic-chat"]}]\n';
    const familyFile = path.join(temporary, 'families.json');
    await writeFile(
      familyFile,
      JSON.stringify({ version: 1, groups: JSON.parse(groups) }),
    );
    const savedFamilies = await readFile(familyFile, 'utf8');
    const child = spawn(
      process.execPath,
      ['scripts/web.mjs', '--config', configFile, '--port', '0'],
      { cwd: root, windowsHide: true, stdio: 'ignore' },
    );
    let serverPid;
    try {
      const original = await descriptor(temporary, child);
      serverPid = original.pid;
      const lock = path.join(temporary, 'request.lock');
      await writeFile(
        lock,
        JSON.stringify({ pid: process.pid, startedAtMs: Date.now() }),
      );
      const blocked = await maintenance(configFile);
      assert.equal(blocked.code, 1);
      assert.equal((await fetch(`${original.url}/api/health`)).status, 200);
      await unlink(lock);
      const replaced = await maintenance(configFile);
      assert.equal(replaced.code, 0, replaced.stderr);
      const current = JSON.parse(replaced.stdout);
      serverPid = current.pid;
      assert.notEqual(current.pid, original.pid);
      assert.equal(current.url, original.url);
      assert.equal((await fetch(`${current.url}/api/health`)).status, 200);
      assert.equal(await readFile(familyFile, 'utf8'), savedFamilies);
      // A changed configuration file is applied by the next restart.
      const before = await (await fetch(`${current.url}/api/health`)).json();
      const changed = JSON.parse(await readFile(configFile, 'utf8'));
      await writeFile(
        configFile,
        JSON.stringify({ ...changed, geminiHomes: [] }),
      );
      const reconfigured = await maintenance(configFile);
      assert.equal(reconfigured.code, 0, reconfigured.stderr);
      const applied = JSON.parse(reconfigured.stdout);
      serverPid = applied.pid;
      const after = await (await fetch(`${applied.url}/api/health`)).json();
      assert.notEqual(after.configDigest, before.configDigest);
      process.kill(applied.pid);
      // The next run must handle a descriptor whose process no longer exists.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const recovered = await maintenance(configFile);
      assert.equal(recovered.code, 0, recovered.stderr);
      serverPid = JSON.parse(recovered.stdout).pid;
      assert.notEqual(serverPid, applied.pid);
      assert.equal(await readFile(familyFile, 'utf8'), savedFamilies);
      const recordFile = path.join(temporary, 'web-server.json');
      const record = JSON.parse(await readFile(recordFile, 'utf8'));
      await writeFile(
        recordFile,
        JSON.stringify({ ...record, pid: process.pid }),
      );
      const unrelated = await maintenance(configFile);
      assert.equal(unrelated.code, 1);
      assert.equal((await fetch(`${current.url}/api/health`)).status, 200);
      assert.equal(await readFile(familyFile, 'utf8'), savedFamilies);
    } finally {
      child.kill();
      if (serverPid) {
        try {
          process.kill(serverPid);
        } catch (error) {
          assert.equal(error.code, 'ESRCH');
        }
      }
      assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
      assert.ok(path.basename(temporary).startsWith('central-restart-test-'));
      await rm(temporary, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  },
);
