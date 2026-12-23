import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { startCentralWeb } = await import('../src/webServer.ts');
const { readFamilies, changeFamilies, readFamilyPreferences } =
  await import('../src/families.ts');
const { orderFamilies } = await import('../src/familyOrder.ts');
const { readTags, changeTags } = await import('../src/tags.ts');
const { readFamilyHistory } = await import('../src/familyHistory.ts');
const { renameChats } = await import('../src/renameChats.ts');
const { readImageFile } = await import('../src/imageFile.ts');
const { StartRefused } = await import('../src/startFolders.ts');
const { manageChats, readLifecycleProgress } =
  await import('../src/chatLifecycle.ts');
const NATIVE_ACTIONS = new Set([
  'lifecycle-progress',
  'manage-chats',
  'rename-chats',
  'assigned-work-items',
  'ado-login',
]);

/** Closes only this fixture's browser, server and verified temporary directory. */
async function closeFixture(temporary, running, browser) {
  await browser?.close();
  for (const server of [running.server, running.remoteServer]) {
    if (!server) continue;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  const cleanup = path.resolve(temporary);
  assert.equal(path.dirname(cleanup), path.resolve(os.tmpdir()));
  assert.ok(path.basename(cleanup).startsWith('central-browser-test-'));
  await rm(cleanup, { recursive: true, force: true });
}

/** Builds invented metadata for provider-free browser scenarios. */
function syntheticSnapshot() {
  const first = 'codex:50000000-0000-4000-8000-000000000001';
  const second = 'claude:local_synthetic-second';
  // Entirely invented data. The executor records commands and never reaches a chat transport.
  return {
    readAtMs: 1000,
    groups: [],
    receipts: [],
    sources: [
      { source: 'codex', ok: true, readAtMs: 1000 },
      { source: 'claude', ok: true, readAtMs: 1000 },
    ],
    chats: [
      {
        key: first,
        source: 'codex',
        nativeId: first.slice(6),
        title: 'Synthetic first task',
        project: 'Example project',
        status: 'idle',
        touchedAtMs: 1000,
        href: 'codex://threads/synthetic',
      },
      {
        key: second,
        source: 'claude',
        nativeId: 'local_synthetic-second',
        title: 'Synthetic second task',
        project: 'Other project',
        status: 'waiting',
        touchedAtMs: 2000,
        href: null,
      },
    ],
  };
}

/** Returns invented provider capabilities with a project-specific default for browser behavior tests. */
function syntheticProviderCatalog(request) {
  return {
    source: 'Synthetic provider catalog',
    fetchedAtMs: 1000,
    ...(request.provider === 'codex'
      ? {}
      : {
          defaultModel: `synthetic-${request.provider}${request.folder?.endsWith('alternate-project') ? '-alternate' : ''}`,
        }),
    models: [
      {
        id: `synthetic-${request.provider}`,
        label: 'Synthetic model',
        efforts: ['low', 'high'],
        ...(request.provider === 'codex' ? { daybreak: true } : {}),
      },
      {
        id: `synthetic-${request.provider}-automatic`,
        label: 'Synthetic automatic model',
        efforts: [],
      },
      {
        id: `synthetic-${request.provider}-alternate`,
        label: 'Synthetic alternate model',
        efforts: ['high', 'medium'],
        resolvesTo: `synthetic-${request.provider}-alternate-1`,
      },
    ],
  };
}

/**
 * Invented items for the first chat. `o<n>` cursors page by position like
 * Codex ordinals; `u<n>` change cursors return the items added after position n.
 */
function syntheticConversation(data, request) {
  const messages = data.conversations[request.chatKey] ?? [];
  const running = data.running === true;
  if (request.after) {
    const from = Number(request.after.slice(1));
    return {
      items: messages.slice(from),
      results: [],
      before: null,
      after: `u${messages.length}`,
      running,
      delta: true,
    };
  }
  const end = request.before
    ? Number(request.before.slice(1))
    : messages.length;
  const start = Math.max(0, end - 20);
  return {
    items: messages.slice(start, end),
    results: [],
    before: start > 0 ? `o${start}` : null,
    after: request.before ? null : `u${messages.length}`,
    running: request.before ? null : running,
    delta: false,
  };
}

/** Searches invented transcript content without reading any provider store. */
function syntheticSearch(data, request) {
  const terms = request.query
    .toLocaleLowerCase('sv-SE')
    .split(/\s+/u)
    .filter(Boolean);
  return {
    matches: data.chats.flatMap((chat) => {
      const body = `${chat.title} ${chat.project} ${(data.conversations[chat.key] ?? []).map((item) => item.text).join(' ')}`;
      return terms.every((term) =>
        body.toLocaleLowerCase('sv-SE').includes(term),
      )
        ? [{ key: chat.key, snippet: body }]
        : [];
    }),
    total: data.chats.length,
    indexed: data.chats.length,
    pending: false,
    failed: 0,
  };
}

/** Runs native-action contracts against invented metadata while leaving provider apps and credential stores untouched. */
function syntheticNativeAction(config, request, data) {
  if (request.action === 'lifecycle-progress')
    return readLifecycleProgress(config, request.requestId);
  if (request.action === 'manage-chats')
    return manageChats(
      config,
      request,
      data.chats,
      async (_config, chat, operation) => {
        if (operation !== 'delete' && chat.source === 'gemini')
          return 'unsupported';
        if (operation === 'delete')
          data.chats = data.chats.filter((row) => row.key !== chat.key);
        else chat.archived = operation === 'archive';
        return 'completed';
      },
    );
  if (request.action === 'rename-chats')
    return renameChats(
      config,
      request,
      data.chats,
      async (_config, chat, title) => {
        data.chats.find((row) => row.key === chat.key).title = title;
      },
    );
  return {
    status: data.workItemsStatus ?? 'ready',
    items: data.workItemsStatus
      ? []
      : [
          {
            id: 67890,
            title: 'Invented assigned task',
            type: 'Task',
            state: 'Active',
            project: 'Example project',
          },
          {
            id: 78901,
            title: 'Another assigned story',
            type: 'User Story',
            state: 'New',
            project: 'Other project',
          },
        ],
    connection: {
      collectionUrl: 'https://ado.example.test/Collection',
      project: '',
    },
  };
}

/** Synthetic public address of the phone's relay; the browser test routes it to the phone listener. */
export const PHONE_URL = 'https://phone.example.invalid/command-central/';

/**
 * Creates synthetic server data and a disposable browser without any chat
 * transport. With `{ remote: true }` the phone's entrance runs too, answering
 * for `PHONE_URL`.
 */
export async function openFixture({ remote = false } = {}) {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-browser-test-'),
  );
  const data = syntheticSnapshot();
  const conversations = {
    'codex:50000000-0000-4000-8000-000000000001': Array.from(
      { length: 25 },
      (_, n) => ({
        id: `synthetic-${n}`,
        kind: n % 2 === 0 ? 'user' : 'assistant',
        text: `Synthetic message ${n}`,
        atMs: 1000 + n,
      }),
    ),
  };
  // Kept off the snapshot: what the conversation action reads and whether its turn runs.
  Object.defineProperty(data, 'conversations', { value: conversations });
  Object.defineProperty(data, 'running', { value: false, writable: true });
  // What a provider has stored for a chat, by chat key, and how a send ends for its recipients.
  Object.defineProperty(data, 'chatSettings', { value: {} });
  Object.defineProperty(data, 'sendOutcome', {
    value: { status: 'pending' },
    writable: true,
  });
  const commands = [];
  const failure = { codex: false };
  if (remote) {
    const bytes = Buffer.from('synthetic Android package');
    const file = 'CommandCentral-1.2.3.apk';
    await writeFile(path.join(temporary, file), bytes);
    await writeFile(
      path.join(temporary, 'latest.json'),
      JSON.stringify({
        versionCode: 123,
        versionName: '1.2.3',
        file,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }),
    );
  }
  const running = await startCentralWeb(
    {
      dataDir: temporary,
      orderRegisterDir: temporary,
      codexHome: temporary,
      claudeSessionRoots: [temporary],
      claudeTranscriptRoot: temporary,
      relations: [],
      ...(remote
        ? { remote: { enabled: true, port: 43124, publicUrl: PHONE_URL } }
        : {}),
    },
    {
      port: 0,
      remotePort: 0,
      assetsDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
      ...(remote ? { appReleaseDir: temporary } : {}),
      async execute(request, origin) {
        commands.push(request);
        if (request.action === 'provider-models')
          return data.catalogError
            ? { models: [], error: data.catalogError }
            : syntheticProviderCatalog(request);
        if (request.action === 'chat-settings')
          return (
            data.chatSettings[request.chatKey] ?? {
              model: `synthetic-${request.chatKey.split(':')[0]}`,
              effort: 'low',
            }
          );
        if (request.action === 'conversation')
          return syntheticConversation(data, request);
        if (request.action === 'image') return readImageFile(request.path);
        if (request.action === 'provider-skills')
          return {
            skills: [
              { name: 'synthetic-plan', description: 'Plans a synthetic task' },
              { name: 'synthetic-review', description: 'Reviews it' },
            ],
          };
        if (request.action === 'search') return syntheticSearch(data, request);
        const config = { dataDir: temporary };
        if (NATIVE_ACTIONS.has(request.action))
          return syntheticNativeAction(config, request, data);
        if (
          request.action === 'create-tag' ||
          request.action === 'tag-chats' ||
          request.action === 'set-tag-color'
        )
          return changeTags(config, request);
        if (
          [
            'save-group',
            'move-chats',
            'merge-groups',
            'rename-group',
            'delete-group',
            'delete-groups',
            'pin-group',
            'sort-families',
            'set-dashboard-layout',
            'set-family-selection',
            'reorder-families',
          ].includes(request.action)
        ) {
          await changeFamilies(config, request, origin);
        }
        if (request.action === 'create-chat') {
          if (data.startRefusal) throw new StartRefused(data.startRefusal);
          return { state: 'created' };
        }
        if (request.action === 'send')
          data.receipts.push({
            requestId: request.requestId,
            results: request.chatKeys.map((key) => ({
              key,
              ...data.sendOutcome,
            })),
          });
        if (request.action === 'snapshot') {
          const groups = await readFamilies(config, []);
          const tags = await readTags(config);
          data.tags = tags.tags;
          data.chatTags = tags.chatTags;
          data.tagColors = tags.tagColors;
          const preferences = await readFamilyPreferences(config);
          data.familySort = preferences.sort;
          data.dashboardLayout = preferences.layout;
          data.familySelections = preferences.selections;
          data.familyHistory = (await readFamilyHistory(config))?.events ?? [];
          data.groups = orderFamilies(groups, data.chats, data.familySort);
          return failure.codex
            ? {
                ...data,
                chats: data.chats.filter((chat) => chat.source !== 'codex'),
                sources: data.sources.map((source) =>
                  source.source === 'codex'
                    ? { ...source, ok: false, readAtMs: null }
                    : source,
                ),
              }
            : data;
        }
        return { ok: true };
      },
    },
  );
  let browser;
  try {
    // Not Edge: on Windows a headless Edge page can leave a hidden window with six GDI
    // handles in Explorer, which stops itself above 9,500 handles.
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    await closeFixture(temporary, running, browser);
    throw error;
  }
  return {
    browser,
    dataDirectory: temporary,
    data,
    commands,
    failCodex: () => {
      failure.codex = true;
    },
    close: () => closeFixture(temporary, running, browser),
    url: running.url,
    remotePort: running.remoteServer?.address()?.port,
  };
}

/** Selects the named family, excluding its adjacent pin and order buttons. */
export function familyButton(page, name) {
  return page.locator('[data-action="group"]').filter({ hasText: name });
}
