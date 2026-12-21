import { app, BrowserWindow, dialog, shell } from 'electron';
import { registerFolderPicker } from './folderPicker.mjs';
import { registerChatOpener } from './chatOpener.mjs';
import { verifyDataDirectory } from './dataDirectory.mjs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

app.setAppUserModelId('local.commandcentral.desktop');
let window;
let startupStage = 'Läser klientkonfiguration';

/** Accepts UTF-8 JSON with or without the BOM emitted by Windows editors. */
async function readJson(file) {
  const contents = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT')
      throw new Error(
        `Konfigurationsfil saknas: ${file}. Kör installationen med -ConfigFile och ett uttryckligt -DataDirectory för din befintliga samling.`,
      );
    throw error;
  });
  return JSON.parse(contents.replace(/^\uFEFF/, ''));
}

const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const zoomFile = () => path.join(app.getPath('userData'), 'zoom.json');

/** The zoom level is a per-computer preference, restored at every start. */
async function readZoom() {
  try {
    const { factor } = await readJson(zoomFile());
    return Number.isFinite(factor)
      ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, factor))
      : 1;
  } catch {
    return 1;
  }
}

/** Ctrl+Plus and Ctrl+Minus step the zoom; null (Ctrl+0) resets it to 100 %. */
function changeZoom(delta) {
  const current = window.webContents.getZoomFactor();
  const factor =
    delta === null
      ? 1
      : Math.min(
          ZOOM_MAX,
          Math.max(ZOOM_MIN, Math.round((current + delta) * 10) / 10),
        );
  window.webContents.setZoomFactor(factor);
  void writeFile(zoomFile(), JSON.stringify({ factor })).catch(() => {
    /* An unsaved zoom level only costs one manual adjustment at the next start. */
  });
}

/** Connects to the one local server; starting the desktop client never creates a second data store. */
async function serverAddress(client, config) {
  const descriptor = path.join(config.dataDir, 'web-server.json');
  let started = false;
  let lastError;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const record = await readJson(descriptor);
      const url = new URL(record.url);
      if (
        url.protocol !== 'http:' ||
        url.hostname !== '127.0.0.1' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/'
      )
        throw new Error('Invalid local address');
      const health = await fetch(`${url.origin}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });
      const value = await health.json();
      if (
        health.ok &&
        value.service === 'command-central' &&
        value.configDigest === record.configDigest
      )
        return url.origin;
      throw new Error('Server health response does not match its descriptor');
    } catch (error) {
      lastError = error;
      /* The owned server may be starting. No remote address is accepted. */
    }
    if (!started) {
      const child = spawn(
        client.node,
        [
          path.join(client.repoRoot, 'scripts/web.mjs'),
          '--config',
          client.configFile,
          '--port',
          String(client.port ?? 43123),
        ],
        {
          cwd: client.repoRoot,
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
        },
      );
      child.on('error', (error) => {
        lastError = error;
      });
      child.unref();
      started = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('Local server unavailable', { cause: lastError });
}

/** Grants clipboard writes only to the verified dashboard's main frame; reads and other permissions remain denied. */
function configureClipboardPermissions(window, origin) {
  const canWrite = (contents, permission, details) =>
    permission === 'clipboard-sanitized-write' &&
    contents === window.webContents &&
    details.isMainFrame &&
    details.requestingUrl?.startsWith(`${origin}/`) === true;
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      callback(canWrite(contents, permission, details));
    },
  );
  window.webContents.session.setPermissionCheckHandler(
    (contents, permission, _origin, details) =>
      canWrite(contents, permission, details),
  );
}

/** The isolated renderer loads the same local web dashboard used by browser clients. */
async function openDashboard() {
  const clientFile =
    process.env.COMMAND_CENTRAL_CLIENT ??
    path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local/share'),
      'CommandCentral',
      'client.json',
    );
  const client = await readJson(clientFile);
  const config = await readJson(client.configFile);
  await verifyDataDirectory(client, config);
  startupStage = 'Ansluter till webbservern';
  const url = await serverAddress(client, config);
  startupStage = 'Öppnar dashboarden';
  window = new BrowserWindow({
    title: 'Command Central',
    show: !app.commandLine.hasSwitch('headless'),
    width: 1540,
    height: 1040,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#0b121b',
    icon: fileURLToPath(
      new URL('../assets/images/command-central.png', import.meta.url),
    ),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  configureClipboardPermissions(window, url);
  registerFolderPicker(window, url);
  registerChatOpener(window, url);
  window.removeMenu();
  const zoom = await readZoom();
  window.webContents.setZoomFactor(zoom);
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta)
      return;
    const key = input.key.toLowerCase();
    if (key === 'r') {
      event.preventDefault();
      window.webContents.reloadIgnoringCache();
    } else if (key === '+' || key === '=') changeZoom(ZOOM_STEP);
    else if (key === '-' || key === '_') changeZoom(-ZOOM_STEP);
    else if (key === '0') changeZoom(null);
    else return;
    event.preventDefault();
  });
  // Links in chat messages open in the system browser; no app window is created.
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== url) event.preventDefault();
  });
  await window.loadURL(url);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app
    .whenReady()
    .then(openDashboard)
    .catch(async (error) => {
      const logFile = path.join(app.getPath('userData'), 'startup.log');
      let detail = `${startupStage}: ${error.message}`;
      if (error.cause) detail += `\n${error.cause.message}`;
      try {
        await appendFile(
          logFile,
          `${new Date().toISOString()} ${detail}\n${error.stack}\n`,
        );
        detail += `\n\nLogg: ${logFile}`;
      } catch {
        /* The original startup failure remains visible if logging is unavailable. */
      }
      void dialog
        .showMessageBox({
          type: 'error',
          title: 'Command Central',
          message: 'Command Central kunde inte öppnas.',
          detail,
        })
        .finally(() => app.quit());
    });
}
