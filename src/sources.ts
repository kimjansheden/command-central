import { extraPage } from './providerSessions';
import { extraSource } from '../shared/extraSources';
import path from 'node:path';
import type {
  ChatSource,
  ConversationCursor,
  ConversationPage,
  ReadOnlyFs,
  SourceReadResult,
} from '../chat-core/shared/contracts.ts';
import { createClaudeSource } from '../chat-core/main/sources/claude/claudeSource.ts';
import { parseClaudeSessionFile } from '../chat-core/main/sources/claude/sessionFile.ts';
import { createCodexSource } from '../chat-core/main/sources/codex/codexSource.ts';
import { createCodexDbReader } from '../chat-core/main/sources/codex/sqliteReader.ts';
import { createCodexTurnReader } from '../chat-core/main/sources/codex/turnHistory.ts';
import { readCodexConversation } from '../chat-core/main/sources/codex/conversationPage.ts';
import {
  readClaudeConversation,
  readClaudeTranscript,
} from '../chat-core/main/sources/claude/transcriptPage.ts';
import { createStartedClaudeSource } from '../chat-core/main/sources/claude/startedSource.ts';
import { createNodeReadOnlyFs } from '../chat-core/main/sources/fs.ts';
import { centralConfigDigest, type CentralConfig } from './config';
import { readCodexTitles, codexDisplayTitle } from './codexTitles';
import { readGeminiConversation } from './geminiHistory';
import {
  claudeStart,
  claudeStartIds,
  claudeStartSessions,
} from './claudeStarts';

/** Composes the package-owned Claude and Codex adapters for one configuration. */
function createCentralSources(config: CentralConfig, fs: ReadOnlyFs) {
  const clock = { now: () => Date.now() };
  const claude = createClaudeSource({
    fs,
    clock,
    sessionRoots: config.claudeSessionRoots,
    transcriptRoot: config.claudeTranscriptRoot,
    includeArchived: true,
  });
  const codex = createCodexSource({
    fs,
    clock,
    dbPath: path.join(config.codexHome, 'state_5.sqlite'),
    dbReader: createCodexDbReader(false, true),
    turnReader: createCodexTurnReader(
      path.join(config.codexHome, 'thread_history_1.sqlite'),
    ),
    globalStatePath: path.join(config.codexHome, '.codex-global-state.json'),
    hostKey: `local:${config.codexHome}`,
    includeArchived: true,
  });
  const startedClaude = createStartedClaudeSource({
    fs,
    clock,
    transcriptRoot: config.claudeTranscriptRoot,
    sessions: () => claudeStartSessions(config),
  });
  return { codex, claude, all: [codex, claude, startedClaude], fs };
}

const sourcesByConfig = new Map<
  string,
  ReturnType<typeof createCentralSources>
>();

/**
 * The adapters for a configuration, kept for the life of the process. They
 * hold the parsed Claude session files and the stores' change signatures, so
 * a refresh parses only what changed since the previous one.
 */
export function centralSources(config: CentralConfig) {
  const key = centralConfigDigest(config);
  let sources = sourcesByConfig.get(key);
  if (sources === undefined) {
    sources = createCentralSources(config, createNodeReadOnlyFs());
    sourcesByConfig.set(key, sources);
  }
  return sources;
}

/** A session Command Central started keeps its own key: Claude Desktop's record of it is left out. */
async function withoutStartedSessions(
  config: CentralConfig,
  results: SourceReadResult[],
): Promise<SourceReadResult[]> {
  const started = await claudeStartIds(config);
  return results.map((result) =>
    result.ok && result.source === 'claude'
      ? {
          ...result,
          chats: result.chats.filter(
            (chat) => !started.has(chat.cliSessionId ?? ''),
          ),
        }
      : result,
  );
}

/** Attempts every source independently; unreadable sources remain explicit failures. */
export async function readCentralSources(
  sources: readonly ChatSource[],
  config: CentralConfig,
): Promise<SourceReadResult[]> {
  const results = await withoutStartedSessions(
    config,
    await Promise.all(sources.map((source) => source.read())),
  );
  try {
    const titles = await readCodexTitles(config.codexHome);
    return results.map((result) =>
      result.ok && result.source === 'codex'
        ? {
            ...result,
            chats: result.chats.map((chat) => ({
              ...chat,
              title: codexDisplayTitle(
                chat.title ?? '',
                titles.get(chat.nativeId),
              ),
            })),
          }
        : result,
    );
  } catch {
    return results.map((result) =>
      result.source === 'codex'
        ? {
            ok: false,
            source: 'codex',
            attemptedAtMs: Date.now(),
            error: 'Codex title index unavailable',
          }
        : result,
    );
  }
}

/** Claude's Desktop id opens a chat; its separate CLI UUID addresses the existing mailbox. */
export async function claudeMailboxTarget(
  sources: ReturnType<typeof centralSources>,
  nativeId: string,
): Promise<string | null> {
  const file = sources.claude.sessionFileOf(nativeId);
  if (file === null) return null;
  return parseClaudeSessionFile(await sources.fs.readText(file)).cliSessionId;
}

/** One page of a chat's messages, read straight from its provider store without a full source read. */
export async function readCentralConversation(
  config: CentralConfig,
  chatKey: string,
  cursor: ConversationCursor,
  fs: ReadOnlyFs = createNodeReadOnlyFs(),
): Promise<ConversationPage> {
  const [source, nativeId] = [
    chatKey.slice(0, chatKey.indexOf(':')),
    chatKey.slice(chatKey.indexOf(':') + 1),
  ];
  if (config.providerHome && extraSource(source))
    return extraPage(config.providerHome, source, nativeId, cursor);
  if (source === 'codex')
    return readCodexConversation(
      {
        fs,
        historyDbPath: path.join(config.codexHome, 'thread_history_1.sqlite'),
        stateDbPath: path.join(config.codexHome, 'state_5.sqlite'),
        nowMs: Date.now(),
      },
      nativeId,
      cursor,
    );
  if (source === 'claude')
    return readClaudeConversation(
      {
        fs,
        sessionRoots: config.claudeSessionRoots,
        transcriptRoot: config.claudeTranscriptRoot,
        nowMs: Date.now(),
      },
      nativeId,
      cursor,
    );
  if (source === 'claude-cli')
    return readClaudeTranscript(
      { fs, transcriptRoot: config.claudeTranscriptRoot, nowMs: Date.now() },
      nativeId,
      [(await claudeStart(config, nativeId)).folder],
      cursor,
    );
  if (source === 'gemini')
    return readGeminiConversation(config, nativeId, cursor);
  throw new Error('This provider cannot be read here');
}
