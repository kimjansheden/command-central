import type { ClaudeSessionRecord } from '../chat-core/main/sources/claude/sessionFile.ts';
import type { CentralConfig } from './config';
import { readLaunchRecords, type CreatedChat } from './launchers';
import { writeCentralJson } from './storage';

/**
 * The Claude Code sessions Command Central started. No provider file describes
 * them, so their launch records hold the title, the archive state and whether
 * the chat has been deleted.
 */

type ClaudeStart = CreatedChat & { chat: NonNullable<CreatedChat['chat']> };

function claudeStarts(records: CreatedChat[]): ClaudeStart[] {
  return records.filter(
    (record): record is ClaudeStart => record.chat?.source === 'claude-cli',
  );
}

/** The sessions to list. Throws when a launch record is unreadable, because it may describe one of them. */
export async function claudeStartSessions(
  config: CentralConfig,
): Promise<ClaudeSessionRecord[]> {
  const { records, unreadable } = await readLaunchRecords(config);
  if (unreadable) throw new Error(`${unreadable} launch record(s) unreadable`);
  return claudeStarts(records)
    .filter(({ chat }) => !chat.deleted)
    .map(({ chat, folder }) => ({
      sessionId: chat.nativeId,
      cliSessionId: chat.nativeId,
      cwd: folder,
      originCwd: null,
      title: chat.title,
      isArchived: chat.archived === true,
      createdAtMs: chat.touchedAtMs,
      lastActivityAtMs: chat.touchedAtMs,
      lastFocusedAtMs: null,
      statusCategory: null,
      hasNeedsAction: false,
    }));
}

/** Ids of every started session, deleted ones included, so none returns through Claude Desktop's list. */
export async function claudeStartIds(
  config: CentralConfig,
): Promise<ReadonlySet<string>> {
  const { records } = await readLaunchRecords(config);
  return new Set(claudeStarts(records).map(({ chat }) => chat.nativeId));
}

/** The launch record of a listed session; throws for any other id. */
export async function claudeStart(
  config: CentralConfig,
  sessionId: string,
): Promise<ClaudeStart> {
  const { records } = await readLaunchRecords(config);
  const found = claudeStarts(records).find(
    ({ chat }) => chat.nativeId === sessionId && !chat.deleted,
  );
  if (!found) throw new Error('Claude session unavailable');
  return found;
}

/**
 * Bridge arguments that let a message start the next turn when the session's background process has
 * ended. The turn gets the permission mode reported at the start. Without a reported mode there are
 * none, because the bridge would choose a mode itself; the message then waits in its mailbox.
 */
export async function claudeStartTurnArguments(
  config: CentralConfig,
  sessionId: string,
): Promise<string[]> {
  const { permissionMode } = await claudeStart(config, sessionId);
  return permissionMode
    ? ['--cli-resume', '--cli-permission-mode', permissionMode]
    : [];
}

/** Saves a changed title, archive state or deletion in the launch record. The caller holds the central lock. */
export async function changeClaudeStart(
  config: CentralConfig,
  sessionId: string,
  change: Partial<Pick<ClaudeStart['chat'], 'title' | 'archived' | 'deleted'>>,
): Promise<void> {
  const record = await claudeStart(config, sessionId);
  await writeCentralJson(config, `launch-${record.requestId}.json`, {
    ...record,
    chat: { ...record.chat, ...change },
  });
}
