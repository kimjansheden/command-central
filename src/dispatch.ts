import { providerStarts } from './providerStart';
import { extraSource, extraNames } from '../shared/extraSources';
import { listExtra } from './providerSessions';
import { providerConsole } from './providerConsole';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CentralConfig,
  CentralRequest,
  CentralStateRequest,
} from './config';
import type { Chat } from '../types';
import { normalizePath } from '../chat-core/main/sources/paths.ts';
import {
  codexTurnArguments,
  hasChatSettings,
  readChatSettings,
  validateChatSettings,
  type ChatSettings,
} from './chatSettings';
import { claudeStartTurnArguments } from './claudeStarts';
import { applyDesktopSettings } from './desktopSettings';
import { centralSnapshot, relatedChatGroups, centralChatLink } from './model';
import { readProviderCatalog, validateProviderChoice } from './providerCatalog';
import { readProviderSkills } from './providerSkills';
import {
  readFamilies,
  changeFamilies,
  readFamilyPreferences,
} from './families';
import { orderFamilies } from './familyOrder';
import {
  readFamilyHistory,
  UNKNOWN_ORIGIN,
  type FamilyOrigin,
} from './familyHistory';
import { readTags, changeTags } from './tags';
import {
  createProviderChat,
  readCreatedChats,
  recordedLaunch,
  runGemini,
} from './launchers';
import {
  projectFolders,
  requireCodexProject,
  startFolder,
} from './startFolders';
import { readGeminiHistory, geminiSession } from './geminiHistory';
import { scheduleSearchIndex, searchChats } from './chatSearch';
import { assignedWorkItems } from './assignedWorkItems';
import { orderAction } from './orderActions';
import { renameChats } from './renameChats';
import {
  manageChats,
  readLifecyclePreferences,
  readLifecycleProgress,
} from './chatLifecycle';
import {
  centralSources,
  claudeMailboxTarget,
  readCentralConversation,
  readCentralSources,
} from './sources';
import {
  readCentralReceipts,
  ReceiptSchema,
  withCentralLock,
  writeCentralJson,
  type CentralReceipt,
} from './storage';
import { attachmentFiles, withAttachments } from './attachments';
import { readImageFile } from './imageFile';
import { familyNotFound } from './refused';
import {
  auditCentralMessage,
  deliverCentralMessage,
  openCentralLink,
  refreshCentralReceipts,
} from './transport';

/** Persists send intent before transport so a retried request id can never send twice. */
async function sendCentralRequest(
  config: CentralConfig,
  request: Extract<CentralRequest, { action: 'send' }>,
  targets: Map<string, string>,
  issueOperatorOrder?: FamilyOrigin['issueOperatorOrder'],
) {
  const file = `receipt-${request.requestId}.json`;
  try {
    return ReceiptSchema.parse(
      JSON.parse(await readFile(path.join(config.dataDir, file), 'utf8')),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let settings: ChatSettings = {
    model: request.model,
    effort: request.effort,
    daybreak: request.daybreak,
  };
  // The request schema allows a choice for one recipient only.
  if (hasChatSettings(settings))
    settings = await validateChatSettings(
      config,
      request.chatKeys[0]!,
      settings,
    );
  // The audit covers the operator's own text; the attachment list is generated here.
  if (request.message) await auditCentralMessage(config, request.message);
  const message = withAttachments(
    request.message,
    await attachmentFiles(config.dataDir, request.attachments ?? []),
  );
  const receipt: CentralReceipt = {
    requestId: request.requestId,
    createdAtMs: Date.now(),
    results: [...new Set(request.chatKeys)].map((key) => ({
      key,
      status: 'sending',
    })),
  };
  await writeCentralJson(config, file, receipt);
  for (const item of receipt.results) {
    const target = targets.get(item.key);
    if (!target) item.status = 'blocked';
    else {
      try {
        Object.assign(
          item,
          await sendToTarget(
            config,
            target,
            message,
            item.key,
            settings,
            issueOperatorOrder,
          ),
        );
      } catch {
        item.status = 'indeterminate';
      }
    }
    await writeCentralJson(config, file, receipt);
  }
  return receipt;
}

/** What the bridge needs to know about the turn a message starts in this kind of chat. */
async function turnArguments(
  config: CentralConfig,
  chatKey: string,
  settings: ChatSettings,
): Promise<string[]> {
  if (chatKey.startsWith('codex:')) return codexTurnArguments(settings);
  if (chatKey.startsWith('claude-cli:'))
    return claudeStartTurnArguments(
      config,
      chatKey.slice('claude-cli:'.length),
    );
  return [];
}

/**
 * Gemini sessions resume through their CLI; native app sessions retain the existing signed bridge.
 * A Codex switch travels with the message. A Claude Desktop chat is switched first, and an
 * unconfirmed switch blocks the message, which would otherwise run with the old settings.
 */
async function sendToTarget(
  config: CentralConfig,
  target: string,
  message: string,
  chatKey: string,
  settings: ChatSettings,
  issueOperatorOrder?: FamilyOrigin['issueOperatorOrder'],
) {
  if (chatKey.startsWith('claude:') && hasChatSettings(settings)) {
    const reason = await applyDesktopSettings(config, chatKey, settings);
    if (reason) return { status: 'blocked' as const, reason };
  }
  if (!target.startsWith('gemini:')) {
    const result = await deliverCentralMessage(
      config,
      target,
      message,
      chatKey.startsWith('claude:')
        ? chatKey.slice('claude:'.length)
        : undefined,
      undefined,
      issueOperatorOrder?.(target, message),
      await turnArguments(config, chatKey, settings),
    );
    return chatKey.startsWith('codex:') &&
      result.status === 'accepted' &&
      result.id
      ? { ...result, status: 'sending' as const }
      : result;
  }
  const record = (await readCreatedChats(config)).find(
    (record) => record.chat?.key === target,
  );
  const session = await geminiSession(config, target.slice(7)).catch(
    () => null,
  );
  const folder = session?.folder || record?.folder;
  if (!folder) return { status: 'blocked' as const };
  await runGemini(config, folder, target.slice(7), message, true, undefined, {
    ...record,
    ...(session ? { home: session.home } : {}),
  });
  return { status: 'delivered' as const };
}

/** Creation and its initial family assignment share the dispatch lock; replay never restores a later moved membership. */
async function createChatInFamily(
  config: CentralConfig,
  request: Extract<CentralRequest, { action: 'create-chat' }>,
  { snapshot, results }: Awaited<ReturnType<typeof readCentralState>>,
  origin: FamilyOrigin,
) {
  // A repeated request gets its recorded outcome, whatever has changed since.
  const recorded = await recordedLaunch(config, request.requestId);
  if (recorded) return recorded;
  await requireCodexProject(request, results);
  const resolved = await validateProviderChoice(config, {
    ...request,
    // The project can decide the models, so a folder that is gone is told before them.
    folder: await startFolder(request.folder),
  });
  if (
    request.familyId &&
    !snapshot.groups.some((group) => group.id === request.familyId)
  )
    throw familyNotFound();
  const created = await createProviderChat(config, resolved);
  if (created.chat && created.familyId && !created.reused)
    await changeFamilies(
      config,
      {
        action: 'move-chats',
        groupId: created.familyId,
        chatKeys: [created.chat.key],
      },
      { ...origin, trigger: 'provider-create' },
    );
  return created;
}

/** Resolves only current selected native addresses before a send; missing addresses become blocked receipts. */
async function resolveTargets(
  sources: ReturnType<typeof centralSources>,
  chats: Chat[],
  selected: string[],
) {
  const targets = new Map<string, string>();
  for (const chat of chats.filter((item) => selected.includes(item.key))) {
    if (extraSource(chat.source)) continue;
    const target =
      chat.source === 'gemini'
        ? chat.key
        : chat.source === 'codex' || chat.source === 'claude-cli'
          ? chat.nativeId
          : await claudeMailboxTarget(sources, chat.nativeId);
    if (target) targets.set(chat.key, target);
  }
  return targets;
}

/** Reads provider stores and resolves native relationship families before any action selects a target. */
async function readCentralState(config: CentralConfig) {
  const sources = centralSources(config);
  const results = await readCentralSources(sources.all, config);
  const snapshot = centralSnapshot(results, [], Date.now());
  const gemini = await readGeminiHistory(config);
  snapshot.chats.push(...gemini.chats);
  if (config.providerHome) {
    for (const source of Object.keys(extraNames)) {
      if (!extraSource(source)) continue;
      const extra = await listExtra(config.providerHome, source).catch(
        () => null,
      );
      if (extra) snapshot.chats.push(...extra);
      snapshot.sources.push({
        source,
        ok: extra !== null,
        readAtMs: extra ? Date.now() : null,
      });
    }
  }
  const created = await readCreatedChats(config);
  const titles = new Map(
    created.flatMap((r) =>
      r.chat &&
      extraSource(r.chat.source) &&
      r.chat.title &&
      !r.chat.title.endsWith(' · ' + r.chat.nativeId.slice(0, 8))
        ? [[r.chat.key, r.chat.title] as const]
        : [],
    ),
  );
  for (const chat of snapshot.chats)
    chat.title = titles.get(chat.key) ?? chat.title;
  const known = new Set(snapshot.chats.map((chat) => chat.key));
  const lifecycle = await readLifecyclePreferences(config);
  snapshot.chats.push(
    ...created.flatMap((record) =>
      record.chat &&
      // Its source lists it from the same record and knows when it has been deleted.
      record.chat.source !== 'claude-cli' &&
      !known.has(record.chat.key) &&
      !lifecycle.deleteRequested.includes(record.chat.key)
        ? [
            {
              ...record.chat,
              ...(extraSource(record.chat.source)
                ? {
                    replyUnavailableReason:
                      'Fortsätt i Agentverktyg på datorn.',
                    status: 'unknown',
                  }
                : {}),
              // Listed under its folder, as its source will list it.
              project: normalizePath(record.folder) ?? record.chat.project,
            },
          ]
        : [],
    ),
  );
  if (
    config.geminiCommand ||
    config.geminiHomes?.length ||
    created.some((record) => record.chat?.source === 'gemini')
  )
    snapshot.sources.push({
      source: 'gemini',
      ok: gemini.ok,
      readAtMs: gemini.ok ? Date.now() : null,
    });
  const discovered = relatedChatGroups(
    [
      ...config.relations,
      ...results.flatMap((result) =>
        result.ok ? (result.relations ?? []) : [],
      ),
    ],
    new Set(snapshot.chats.map((chat) => chat.key)),
  ).map((group) => ({
    ...group,
    name: `Familj: ${snapshot.chats.find((chat) => group.chatKeys.includes(chat.key))?.title ?? 'Relaterade chattar'}`.slice(
      0,
      80,
    ),
  }));
  snapshot.groups = await readFamilies(config, discovered);
  scheduleSearchIndex(
    config,
    snapshot.chats,
    (key, cursor) => readCentralConversation(config, key, cursor),
    snapshot.sources
      .filter((source) => !source.ok)
      .map((source) => source.source),
  );
  return { sources, snapshot, results };
}

/** Persists new delivery receipts so an expired native receipt cannot downgrade a confirmed outcome. */
async function readConfirmedReceipts(config: CentralConfig) {
  const saved = await readCentralReceipts(config);
  const receipts = await refreshCentralReceipts(config, saved);
  for (const receipt of receipts) {
    if (
      JSON.stringify(receipt) ===
      JSON.stringify(saved.find((old) => old.requestId === receipt.requestId))
    )
      continue;
    await writeCentralJson(
      config,
      `receipt-${receipt.requestId}.json`,
      receipt,
    );
  }
  return receipts;
}

/** One request reads live ids again before an outward action; only explicit send/open actions act on apps. */
async function dispatchUnlocked(
  config: CentralConfig,
  request: CentralStateRequest,
  origin: FamilyOrigin,
) {
  if (
    request.action === 'create-tag' ||
    request.action === 'tag-chats' ||
    request.action === 'set-tag-color'
  )
    return changeTags(config, request);
  if (request.action === 'set-family-selection') {
    // Selection edits require an initialized partition and never rescan provider histories.
    await access(path.join(config.dataDir, 'families.json'));
    return changeFamilies(config, request, origin);
  }
  const state = await readCentralState(config);
  const { sources, snapshot } = state;
  if (request.action === 'manage-chats')
    return manageChats(config, request, snapshot.chats);
  if (request.action === 'rename-chats')
    return renameChats(config, request, snapshot.chats);
  if (request.action === 'create-chat')
    return createChatInFamily(config, request, state, origin);
  if (request.action === 'snapshot') {
    const chats = snapshot.chats.filter((chat) => !chat.archived);
    const receipts = await readConfirmedReceipts(config);
    const { tags, chatTags, tagColors } = await readTags(config);
    const {
      sort: familySort,
      layout: dashboardLayout,
      selections: familySelections,
    } = await readFamilyPreferences(config);
    return {
      ...snapshot,
      providerStarts: providerStarts(config),
      chats,
      projects: await projectFolders(state.results, chats),
      groups: orderFamilies(snapshot.groups, chats, familySort),
      familySort,
      dashboardLayout,
      familySelections,
      familyHistory: (await readFamilyHistory(config))?.events ?? [],
      tags,
      chatTags,
      tagColors,
      receipts,
    };
  }
  if (request.action !== 'send') return changeFamilies(config, request, origin);
  const targets = await resolveTargets(
    sources,
    snapshot.chats,
    request.chatKeys,
  );
  return sendCentralRequest(
    config,
    request,
    targets,
    origin.issueOperatorOrder,
  );
}

/** The lock covers source reads, personal group edits and delivery idempotency. */
export async function dispatchCentral(
  config: CentralConfig,
  request: CentralRequest,
  origin: FamilyOrigin = UNKNOWN_ORIGIN,
) {
  if (request.action === 'orders')
    return orderAction(config, request.command).catch((error: unknown) => ({
      error:
        error instanceof Error
          ? error.message
          : 'Beställningsåtgärden misslyckades.',
    }));
  if (request.action === 'lifecycle-progress')
    return readLifecycleProgress(config, request.requestId);
  if (
    request.action === 'assigned-work-items' ||
    request.action === 'ado-login'
  )
    return assignedWorkItems(config, request);
  if (request.action === 'open') {
    const [source, nativeId = ''] = request.chatKey.split(':');
    const link =
      source === 'codex' || source === 'claude'
        ? centralChatLink(source, nativeId)
        : null;
    if (!link) throw new Error('Chat link is unavailable');
    await openCentralLink(link);
    return { ok: true };
  }
  if (request.action === 'search') return searchChats(config, request.query);
  if (request.action === 'provider-console')
    return providerConsole(config.skillsRoot, request).catch(
      (error: unknown) => ({
        error:
          error instanceof Error && !('code' in error)
            ? error.message
            : 'Kontrollera installation och projektmapp.',
      }),
    );
  if (request.action === 'provider-models')
    return readProviderCatalog(config, request.provider, request.folder);
  if (request.action === 'provider-skills')
    return readProviderSkills(config, request.provider);
  // The provider stores hold these values, so no source read or lock is needed.
  if (request.action === 'chat-settings')
    return readChatSettings(config, request.chatKey);
  // Reading an image touches no Command Central state, so it needs no lock.
  if (request.action === 'image') return readImageFile(request.path);
  // Reading one chat's page touches no Command Central state, so it needs no lock.
  if (request.action === 'conversation')
    return readCentralConversation(config, request.chatKey, {
      ...(request.before ? { before: request.before } : {}),
      ...(request.after ? { after: request.after } : {}),
    });
  return withCentralLock(config, () =>
    dispatchUnlocked(config, request, origin),
  );
}
