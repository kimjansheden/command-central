import {
  CHAT_SOURCES,
  type ChatSource,
  type ChatSourceId,
  type Clock,
  type RawChat,
  type ReadOnlyFs,
} from '../../../shared/contracts';
import { DEFAULT_PATH_OPTIONS } from '../paths';
import { claudeRawChat } from './rawChat';
import type { ClaudeSessionRecord } from './sessionFile';
import {
  readTranscriptTurnState,
  TranscriptLocator,
  UNKNOWN_TURN,
  type TranscriptSignal,
} from './transcriptTail';

/**
 * ChatSource for the Claude Code sessions the host application started itself.
 * The host's own records say which sessions exist; the transcript store is
 * never searched for others.
 */

const SOURCE_ID: ChatSourceId = CHAT_SOURCES[2];

export interface StartedClaudeSourceDeps {
  readonly fs: ReadOnlyFs;
  readonly clock: Clock;
  readonly transcriptRoot: string;
  /** Every session to list, archived ones included; a rejection fails the whole read. */
  readonly sessions: () => Promise<readonly ClaudeSessionRecord[]>;
}

export function createStartedClaudeSource(
  deps: StartedClaudeSourceDeps,
): ChatSource {
  // A turn that is not running changes only when its transcript is written, so each version is read once.
  const settled = new Map<
    string,
    { readonly version: string; readonly signal: TranscriptSignal }
  >();

  /**
   * The start is the only activity the host records, so the transcript is read
   * at any age. Throws when it exists but cannot be read.
   */
  async function turnSignal(
    record: ClaudeSessionRecord,
    nowMs: number,
    locator: TranscriptLocator,
  ): Promise<TranscriptSignal> {
    const transcript = await locator.locate(record.cliSessionId, [record.cwd]);
    const stat = transcript === null ? null : await deps.fs.stat(transcript);
    if (transcript === null || stat === null) return UNKNOWN_TURN;
    const version = `${transcript}|${stat.sizeBytes}|${stat.mtimeMs}`;
    const cached = settled.get(record.sessionId);
    if (cached?.version === version) return cached.signal;
    const signal = await readTranscriptTurnState(deps.fs, transcript, nowMs);
    if (signal.turnState !== 'running')
      settled.set(record.sessionId, { version, signal });
    return signal;
  }

  /** A chat without a readable transcript stays listed, with an unknown state. */
  async function toRawChat(
    record: ClaudeSessionRecord,
    nowMs: number,
    locator: TranscriptLocator,
  ): Promise<RawChat> {
    const signal = await turnSignal(record, nowMs, locator).catch(
      () => UNKNOWN_TURN,
    );
    const chat = claudeRawChat(SOURCE_ID, record, signal, DEFAULT_PATH_OPTIONS);
    return {
      ...chat,
      // The record holds only the start, so every later entry counts as activity.
      touchedAtMs: Math.max(chat.touchedAtMs, signal.lastEntryAtMs ?? 0),
      signals: {
        ...chat.signals,
        // Nothing records when such a chat was last looked at.
        unread: false,
        unrecorded: signal === UNKNOWN_TURN,
      },
    };
  }

  return {
    id: SOURCE_ID,
    // The host's records have no cheap change probe; a read costs one stat per settled chat.
    hasChanged: () => Promise.resolve(true),
    async read() {
      const attemptedAtMs = deps.clock.now();
      try {
        const locator = new TranscriptLocator(deps.fs, deps.transcriptRoot);
        const chats: RawChat[] = [];
        for (const record of await deps.sessions())
          chats.push(await toRawChat(record, attemptedAtMs, locator));
        return {
          ok: true,
          source: SOURCE_ID,
          readAtMs: attemptedAtMs,
          chats,
          codexProjects: [],
        };
      } catch (error) {
        return {
          ok: false,
          source: SOURCE_ID,
          attemptedAtMs,
          error: `Started Claude sessions unreadable: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  };
}
