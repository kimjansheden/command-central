import type {
  ChatKey,
  ChatSourceId,
  EpochMs,
  RawChat,
} from '../../../shared/contracts';
import { normalizePath, type PathOptions } from '../paths';
import type { ClaudeSessionRecord } from './sessionFile';
import type { TranscriptSignal } from './transcriptTail';

/** How a Claude chat is described from its recorded session and its transcript's turn state. */

// A turn's end is recorded within seconds of its last entry; an entry this much later belongs to a turn the record lacks.
const OUTSIDE_TURN_MS = 60_000;
// Activity this long after the last focus counts as unseen (clock/IO jitter).
const UNREAD_GRACE_MS = 5_000;

/** The latest activity the session record itself holds. */
export function recordedActivityMs(record: ClaudeSessionRecord): EpochMs {
  return record.lastActivityAtMs ?? record.createdAtMs ?? 0;
}

/** Combines a session record with its transcript; a turn later than the record decides the activity time. */
export function claudeRawChat(
  source: ChatSourceId,
  record: ClaudeSessionRecord,
  signal: TranscriptSignal,
  pathOptions: PathOptions,
): RawChat {
  const recordedAtMs = recordedActivityMs(record);
  // The transcript holds a later turn than the app recorded: that turn is the
  // chat's latest activity, and the app's summary describes the turn before it.
  const outsideTurn =
    (signal.lastEntryAtMs ?? 0) > recordedAtMs + OUTSIDE_TURN_MS;
  const touchedAtMs = outsideTurn ? signal.lastEntryAtMs! : recordedAtMs;
  const unseenActivity =
    (record.lastActivityAtMs !== null || outsideTurn) &&
    touchedAtMs > (record.lastFocusedAtMs ?? 0) + UNREAD_GRACE_MS;
  return {
    key: `${source}:${record.sessionId}` as ChatKey,
    source,
    nativeId: record.sessionId,
    cliSessionId: record.cliSessionId,
    title: record.title,
    ...(record.isArchived ? { archived: true } : {}),
    // originCwd first so a worktree session attributes to its origin repo.
    cwd: normalizePath(record.originCwd || record.cwd || '', pathOptions),
    createdAtMs: record.createdAtMs ?? touchedAtMs,
    touchedAtMs,
    codexProjectId: null,
    codexProjectless: false,
    signals: {
      turnState: signal.turnState,
      transcriptMtimeMs: signal.transcriptMtimeMs,
      limitResetsAtMs: signal.limitResetsAtMs ?? null,
      // A summary category describes the result, not whether the user must act.
      needsAction:
        record.hasNeedsAction && !outsideTurn && signal.turnState !== 'running',
      unread: unseenActivity && signal.turnState !== 'running',
    },
  };
}
