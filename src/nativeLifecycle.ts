import { extraSource } from '../shared/extraSources';
import { lstat, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Chat } from '../types';
import type { CentralConfig } from './config';
import { centralSources } from './sources';
import { changeClaudeStart, claudeStart } from './claudeStarts';
import { updateNativeMetadata } from './nativeRename';
import { geminiSessionFiles } from './geminiHistory';
import { geminiHistoryHomes } from './geminiRuntime';
import { TranscriptLocator } from '../chat-core/main/sources/claude/transcriptTail';
import { parseClaudeSessionFile } from '../chat-core/main/sources/claude/sessionFile';
import { readJsonProcess } from './jsonProcess';

export type LifecycleOperation = 'archive' | 'unarchive' | 'delete';
export type NativeLifecycleStatus =
  'completed' | 'awaiting-confirmation' | 'unsupported';

// One pipe per bridge directory, held until server exit or a failed request and replaced after success.
// Discovery starts PowerShell, so retaining the address avoids repeating it for every batch target.
const codexPipes = new Map<string, string>();

/** Deletes enumerated regular files only after all resolved targets are proven inside the configured native stores. */
export async function deleteNativeFiles(
  files: string[],
  roots: string[],
): Promise<void> {
  const allowed = await Promise.all(
    roots.map(async (root) => {
      try {
        return await realpath(root);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    }),
  );
  for (const file of files) {
    const resolved = await realpath(file);
    if (
      !(await lstat(file)).isFile() ||
      !allowed.some((root) => {
        if (root === null) return false;
        const relative = path.relative(root, resolved);
        return (
          relative !== '' &&
          !relative.startsWith(`..${path.sep}`) &&
          relative !== '..' &&
          !path.isAbsolute(relative)
        );
      })
    )
      throw new Error('Native deletion target outside configured stores');
  }
  for (const file of files) await unlink(file);
}

/** Uses the Desktop tools for native archive/delete, including the provider's own deletion confirmation. */
async function manageCodex(
  config: CentralConfig,
  chat: Chat,
  operation: LifecycleOperation,
): Promise<NativeLifecycleStatus> {
  if (!config.bridgeRoot) throw new Error('Codex Desktop bridge unavailable');
  const result = await readJsonProcess(
    [
      process.execPath,
      fileURLToPath(
        new URL('../scripts/codex-chat-action.mjs', import.meta.url),
      ),
      config.bridgeRoot,
    ],
    JSON.stringify({
      nativeId: chat.nativeId,
      operation,
      pipe: codexPipes.get(config.bridgeRoot),
    }),
    (value) => value,
    true,
  ).catch((error: unknown) => {
    codexPipes.delete(config.bridgeRoot!);
    throw error;
  });
  const response = z
    .object({ ok: z.literal(true), pipe: z.string().optional() })
    .safeParse(result);
  if (!response.success) {
    codexPipes.delete(config.bridgeRoot);
    throw new Error('Native request not confirmed');
  }
  if (response.data.pipe) codexPipes.set(config.bridgeRoot, response.data.pipe);
  const db = new DatabaseSync(path.join(config.codexHome, 'state_5.sqlite'), {
    readOnly: true,
  });
  try {
    const current = db
      .prepare('SELECT archived FROM threads WHERE id = ?')
      .get(chat.nativeId);
    if (operation === 'delete')
      return current ? 'awaiting-confirmation' : 'completed';
    if (!current || Boolean(current['archived']) !== (operation === 'archive'))
      throw new Error('Native archive state not confirmed');
    return 'completed';
  } finally {
    db.close();
  }
}

/** The Desktop metadata file of a Claude chat, null for a session started here, and its located CLI transcript, if any. */
export async function claudeChatFiles(
  config: CentralConfig,
  chat: Chat,
): Promise<{ session: string | null; transcript: string | null }> {
  const sources = centralSources(config);
  const locator = new TranscriptLocator(
    sources.fs,
    config.claudeTranscriptRoot,
  );
  if (chat.source === 'claude-cli') {
    const { folder } = await claudeStart(config, chat.nativeId);
    return {
      session: null,
      transcript: await locator.locate(chat.nativeId, [folder]),
    };
  }
  const session = sources.claude.sessionFileOf(chat.nativeId);
  if (!session) throw new Error('Claude session unavailable');
  const metadata = parseClaudeSessionFile(await readFile(session, 'utf8'));
  if (metadata.sessionId !== chat.nativeId)
    throw new Error('Native identity changed');
  const transcript = await locator.locate(metadata.cliSessionId, [
    metadata.originCwd,
    metadata.cwd,
  ]);
  return { session, transcript };
}

/** Claude's Desktop metadata controls archival. Deletion removes the selected metadata and its located CLI transcript. */
async function manageClaude(
  config: CentralConfig,
  chat: Chat,
  operation: LifecycleOperation,
): Promise<NativeLifecycleStatus> {
  if (operation !== 'delete') {
    const file = centralSources(config).claude.sessionFileOf(chat.nativeId);
    if (!file) throw new Error('Claude session unavailable');
    await updateNativeMetadata(
      file,
      { field: 'isArchived', id: chat.nativeId },
      operation === 'archive',
    );
    return 'completed';
  }
  const { session, transcript } = await claudeChatFiles(config, chat);
  await deleteNativeFiles(
    [transcript, session].filter((file) => file !== null),
    [...config.claudeSessionRoots, config.claudeTranscriptRoot],
  );
  return 'completed';
}

/** A session started here is archived and marked deleted in its launch record, the latter only once its transcript is gone. */
async function manageStartedClaude(
  config: CentralConfig,
  chat: Chat,
  operation: LifecycleOperation,
): Promise<NativeLifecycleStatus> {
  if (operation === 'delete') {
    const { transcript } = await claudeChatFiles(config, chat);
    if (transcript)
      await deleteNativeFiles([transcript], [config.claudeTranscriptRoot]);
  }
  await changeClaudeStart(
    config,
    chat.nativeId,
    operation === 'delete'
      ? { deleted: true }
      : { archived: operation === 'archive' },
  );
  return 'completed';
}

/** Active turns cannot be archived or removed through this adapter. Gemini deletion covers duplicate native history copies. */
export async function manageNativeChat(
  config: CentralConfig,
  chat: Chat,
  operation: LifecycleOperation,
): Promise<NativeLifecycleStatus> {
  if (extraSource(chat.source)) return 'unsupported';
  if (chat.status === 'working')
    throw new Error('Wait for the active turn to finish');
  if (chat.source === 'codex') return manageCodex(config, chat, operation);
  if (chat.source === 'claude') return manageClaude(config, chat, operation);
  if (chat.source === 'claude-cli')
    return manageStartedClaude(config, chat, operation);
  if (operation !== 'delete') return 'unsupported';
  const files = await geminiSessionFiles(config, chat.nativeId);
  const roots = await geminiHistoryHomes(config);
  await deleteNativeFiles(files, roots);
  return 'completed';
}
