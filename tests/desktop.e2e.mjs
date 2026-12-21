import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { register } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { _electron, chromium } from '@playwright/test';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { startCentralWeb } = await import('../src/webServer.ts');
const packagedExecutable = fileURLToPath(
  new URL('../dist/desktop/win-unpacked/CommandCentral.exe', import.meta.url),
);

/** Observes a normally spawned client without an inspector owning its server process. */
async function launchNormalDesktop(env) {
  const child = spawn(
    packagedExecutable,
    [
      '--remote-debugging-port=0',
      '--headless',
      `--user-data-dir=${path.dirname(env.COMMAND_CENTRAL_CLIENT)}/profile`,
    ],
    { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );
  let output = '';
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  let browser;
  try {
    for (let attempt = 0; attempt < 80; attempt++) {
      const endpoint = output.match(
        /DevTools listening on (ws:\/\/[^\s]+)/,
      )?.[1];
      if (endpoint) {
        browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 });
        const context = browser.contexts()[0];
        const page =
          context.pages()[0] ??
          (await context.waitForEvent('page', { timeout: 10000 }));
        await page.waitForFunction(
          () =>
            document
              .querySelector('#connection')
              ?.getAttribute('data-connected') === 'true',
          undefined,
          { timeout: 15000 },
        );
        return { child, browser, page };
      }
      assert.equal(child.exitCode, null, output);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.fail('The client did not open its dashboard');
  } catch (error) {
    await browser?.close();
    child.kill();
    throw error;
  }
}

/** Disconnects observation and stops only the test client; the detached shared server remains alive. */
async function closeNormalDesktop(desktop) {
  if (!desktop) return;
  await desktop.browser.close();
  const exited = new Promise((resolve) => desktop.child.once('exit', resolve));
  desktop.child.kill();
  await exited;
}

test('the packaged Electron client renders the shared server with an isolated renderer', async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-desktop-test-'),
  );
  const config = {
    dataDir: temporary,
    orderRegisterDir: temporary,
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
  };
  const actions = [];
  const snapshot = {
    readAtMs: 1000,
    chats: [],
    groups: [],
    receipts: [],
    sources: [
      { source: 'codex', ok: true, readAtMs: 1000 },
      { source: 'claude', ok: true, readAtMs: 1000 },
    ],
  };
  const running = await startCentralWeb(config, {
    port: 0,
    assetsDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    execute: (request) => {
      actions.push(request);
      return Promise.resolve(snapshot);
    },
  });
  const configFile = path.join(temporary, 'config.json');
  const clientFile = path.join(temporary, 'client.json');
  await writeFile(configFile, '\uFEFF' + JSON.stringify(config));
  await writeFile(
    clientFile,
    '\uFEFF' +
      JSON.stringify({
        configFile,
        dataDir: config.dataDir,
        orderRegisterDir: config.dataDir,
        node: process.execPath,
        repoRoot: fileURLToPath(new URL('../', import.meta.url)),
      }),
  );
  const env = { ...process.env, COMMAND_CENTRAL_CLIENT: clientFile };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_TEST_CONTEXT;
  let desktop;
  try {
    desktop = await _electron.launch({
      executablePath: packagedExecutable,
      env,
      args: ['--headless', `--user-data-dir=${temporary}/profile`],
      timeout: 30000,
    });
    const page = await desktop.firstWindow({ timeout: 20000 });
    await page.waitForFunction(
      () =>
        document
          .querySelector('#connection')
          ?.getAttribute('data-connected') === 'true',
    );
    assert.equal(new URL(page.url()).origin, running.url);
    assert.equal(await page.title(), 'Command Central');
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    const security = await desktop.evaluate(({ BrowserWindow }) => {
      const preferences =
        BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return {
        sandbox: preferences.sandbox,
        contextIsolation: preferences.contextIsolation,
        nodeIntegration: preferences.nodeIntegration,
      };
    });
    assert.deepEqual(security, {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    });
    // The menu is hidden, so reload must also work through native key events.
    for (const modifiers of [['control'], ['control', 'shift']]) {
      await page.evaluate(() => {
        window.reloadMarker = true;
      });
      const navigation = page.waitForEvent('domcontentloaded');
      await desktop.evaluate(({ BrowserWindow }, keys) => {
        BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({
          type: 'keyDown',
          keyCode: 'R',
          modifiers: keys,
        });
      }, modifiers);
      await navigation;
      assert.equal(await page.evaluate(() => window.reloadMarker), undefined);
    }
    await desktop.close();
    desktop = await _electron.launch({
      executablePath: packagedExecutable,
      env,
      args: ['--headless', `--user-data-dir=${temporary}/profile`],
      timeout: 30000,
    });
    const reopened = await desktop.firstWindow({ timeout: 20000 });
    await reopened.waitForFunction(
      () =>
        document
          .querySelector('#connection')
          ?.getAttribute('data-connected') === 'true',
    );
    assert.equal(new URL(reopened.url()).origin, running.url);
    assert.ok(actions.length > 0);
    assert.ok(actions.every((request) => request.action === 'snapshot'));
  } finally {
    await desktop?.close();
    running.server.closeAllConnections();
    await new Promise((resolve) => running.server.close(resolve));
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('central-desktop-test-'));
    await rm(temporary, { recursive: true, force: true });
  }
});

test('the native navigation bridge accepts only canonical provider links', async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-native-open-test-'),
  );
  const config = {
    dataDir: temporary,
    orderRegisterDir: temporary,
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
  };
  const running = await startCentralWeb(config, {
    port: 0,
    assetsDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    execute: async () => ({
      readAtMs: 1000,
      chats: [],
      groups: [],
      receipts: [],
      sources: [],
    }),
  });
  let desktop;
  try {
    const configFile = path.join(temporary, 'config.json');
    const clientFile = path.join(temporary, 'client.json');
    await writeFile(configFile, JSON.stringify(config));
    await writeFile(
      clientFile,
      JSON.stringify({
        configFile,
        dataDir: temporary,
        orderRegisterDir: temporary,
        node: process.execPath,
        repoRoot: fileURLToPath(new URL('../', import.meta.url)),
      }),
    );
    const env = { ...process.env, COMMAND_CENTRAL_CLIENT: clientFile };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_TEST_CONTEXT;
    desktop = await _electron.launch({
      executablePath: packagedExecutable,
      env,
      args: ['--headless', `--user-data-dir=${temporary}/profile`],
    });
    const page = await desktop.firstWindow();
    await page.waitForFunction(
      () => location.protocol === 'http:' && !!window.commandCentral?.openChat,
    );
    assert.deepEqual(
      await page.evaluate(async () => ({
        write: (await navigator.permissions.query({ name: 'clipboard-write' }))
          .state,
        read: (await navigator.permissions.query({ name: 'clipboard-read' }))
          .state,
      })),
      { write: 'granted', read: 'denied' },
    );
    await desktop.evaluate(({ shell }) => {
      globalThis.nativeOpenUrls = [];
      shell.openExternal = async (href) => {
        globalThis.nativeOpenUrls.push(href);
      };
    });
    const links = [
      'codex://threads/50000000-0000-4000-8000-000000000001',
      'claude://code/continue?session=local_synthetic',
    ];
    for (const href of links)
      await page.evaluate((link) => window.commandCentral.openChat(link), href);
    for (const href of [
      'https://example.invalid',
      'file:///C:/Synthetic/file',
      'codex://threads/not-an-id',
      'claude://code/new?folder=C%3A%2FSynthetic',
    ]) {
      await assert.rejects(
        page.evaluate((link) => window.commandCentral.openChat(link), href),
        /Invalid chat link/,
      );
    }
    assert.deepEqual(
      await desktop.evaluate(() => globalThis.nativeOpenUrls),
      links,
    );
  } finally {
    await desktop?.close();
    running.server.closeAllConnections();
    await new Promise((resolve) => running.server.close(resolve));
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('central-native-open-test-'));
    await rm(temporary, { recursive: true, force: true });
  }
});

test('the packaged client starts a missing server and leaves that server available to other clients', async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-desktop-test-'),
  );
  const config = {
    dataDir: temporary,
    orderRegisterDir: temporary,
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
  };
  const configFile = path.join(temporary, 'config.json');
  const clientFile = path.join(temporary, 'client.json');
  await writeFile(configFile, JSON.stringify(config));
  await writeFile(
    clientFile,
    JSON.stringify({
      configFile,
      dataDir: config.dataDir,
      orderRegisterDir: config.dataDir,
      node: process.execPath,
      repoRoot: fileURLToPath(new URL('../', import.meta.url)),
      port: 0,
    }),
  );
  const env = { ...process.env, COMMAND_CENTRAL_CLIENT: clientFile };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_TEST_CONTEXT;
  let desktop;
  let serverPid;
  try {
    desktop = await launchNormalDesktop(env);
    const record = JSON.parse(
      await readFile(path.join(temporary, 'web-server.json'), 'utf8'),
    );
    assert.ok(record, 'The app must start its server');
    serverPid = record.pid;
    assert.ok(Number.isInteger(serverPid));
    const page = await fetch(record.url, { signal: AbortSignal.timeout(3000) });
    assert.equal(page.status, 200);
    assert.equal(new URL(desktop.page.url()).origin, record.url);
    await closeNormalDesktop(desktop);
    desktop = undefined;
    const response = await fetch(`${record.url}/api/health`, {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).service, 'command-central');
    desktop = await launchNormalDesktop(env);
    assert.equal(new URL(desktop.page.url()).origin, record.url);
    assert.equal(
      JSON.parse(
        await readFile(path.join(temporary, 'web-server.json'), 'utf8'),
      ).pid,
      serverPid,
    );
  } finally {
    await closeNormalDesktop(desktop);
    if (serverPid) {
      try {
        process.kill(serverPid);
      } catch (error) {
        assert.equal(error.code, 'ESRCH');
      }
    }
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('central-desktop-test-'));
    await rm(temporary, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});

test('the packaged sandboxed app fills the project path through its native directory bridge', async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-picker-test-'),
  );
  const config = {
    dataDir: temporary,
    orderRegisterDir: temporary,
    codexHome: temporary,
    claudeSessionRoots: [temporary],
    claudeTranscriptRoot: temporary,
    relations: [],
  };
  const snapshot = {
    readAtMs: 1000,
    chats: [],
    groups: [],
    receipts: [],
    sources: [],
  };
  const actions = [];
  const running = await startCentralWeb(config, {
    port: 0,
    assetsDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    execute: async (request) => {
      actions.push(request);
      return request.action === 'provider-models'
        ? { models: [], source: 'Synthetic catalog', fetchedAtMs: 1000 }
        : snapshot;
    },
  });
  let desktop;
  try {
    const configFile = path.join(temporary, 'config.json');
    const clientFile = path.join(temporary, 'client.json');
    await writeFile(configFile, JSON.stringify(config));
    await writeFile(
      clientFile,
      JSON.stringify({
        configFile,
        dataDir: config.dataDir,
        orderRegisterDir: config.dataDir,
        repoRoot: fileURLToPath(new URL('../', import.meta.url)),
        node: process.execPath,
      }),
    );
    const env = { ...process.env, COMMAND_CENTRAL_CLIENT: clientFile };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_TEST_CONTEXT;
    desktop = await _electron.launch({
      executablePath: packagedExecutable,
      env,
      args: ['--headless', `--user-data-dir=${temporary}/profile`],
      timeout: 30000,
    });
    const page = await desktop.firstWindow();
    await page.waitForFunction(
      () =>
        document
          .querySelector('#connection')
          ?.getAttribute('data-connected') === 'true',
    );
    await desktop.evaluate(({ dialog }) => {
      let calls = 0;
      dialog.showOpenDialog = async () =>
        ++calls === 1
          ? { canceled: false, filePaths: ['C:/Synthetic/native-folder'] }
          : { canceled: true, filePaths: [] };
    });
    await page.getByRole('button', { name: 'Ny chatt', exact: true }).click();
    await page
      .getByRole('button', { name: 'Välj projektmapp…', exact: true })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector('#new-folder').value ===
        'C:/Synthetic/native-folder',
    );
    await page.getByLabel('Projektmapp', { exact: true }).click();
    assert.equal(
      await page.getByLabel('Projektmapp', { exact: true }).inputValue(),
      'C:/Synthetic/native-folder',
    );
    assert.equal(
      await page
        .getByLabel('Chattnamn (valfritt)', { exact: true })
        .getAttribute('required'),
      null,
    );
    assert.ok(
      actions.every((request) =>
        ['snapshot', 'provider-models'].includes(request.action),
      ),
    );
  } finally {
    await desktop?.close();
    running.server.closeAllConnections();
    await new Promise((resolve) => running.server.close(resolve));
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('central-picker-test-'));
    await rm(temporary, { recursive: true, force: true, maxRetries: 10 });
  }
});
