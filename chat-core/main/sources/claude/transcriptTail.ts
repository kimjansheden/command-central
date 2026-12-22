import path from 'node:path';

import {
  DEFAULT_THRESHOLDS,
  type EpochMs,
  type ReadOnlyFs,
  type TurnState,
} from '../../../shared/contracts';
import { parseJsonLines } from '../fs';
import type { TurnSignal } from '../codex/rolloutTail';

/**
 * Turn state from the tail of a Claude Code CLI transcript. The session file alone cannot tell running from finished, so
 * the transcript is the oracle.
 */

const TAIL_BYTES = 256 * 1024;
const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;
// Claude Code turns this text into a user entry when the user interrupts.
const INTERRUPT_MARKER = '[Request interrupted by user';

/** Claude Code names a project directory after its cwd with every non-alphanumeric replaced by `-`. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function userText(entry: Record<string, unknown>): string {
  const message = entry['message'];
  const content = isRecord(message) ? message['content'] : undefined;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const first: unknown = content[0];
    if (isRecord(first) && typeof first['text'] === 'string') {
      return first['text'];
    }
  }
  return '';
}

export type Verdict = 'finished' | 'aborted' | 'limited' | 'in-flight';

/** The last assistant or user entry; `system` and other entries after it do not matter. */
function lastTurnEntry(
  entries: readonly unknown[],
): Record<string, unknown> | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (
      isRecord(entry) &&
      (entry['type'] === 'assistant' || entry['type'] === 'user')
    )
      return entry;
  }
  return null;
}

/** Claude Code ends a turn stopped by the usage limit with a synthetic rate_limit error message. */
function isUsageLimitStop(entry: Record<string, unknown>): boolean {
  return entry['isApiErrorMessage'] === true && entry['error'] === 'rate_limit';
}

/** When the limit resets, from the quota the error message records (epoch seconds). */
function limitResetsAtMs(entry: Record<string, unknown>): number | null {
  const quota = entry['quotaLimits'];
  const params = entry['apiErrorParams'];
  const info = isRecord(params) ? params['rate_limit_info'] : undefined;
  const seconds = isRecord(quota)
    ? quota['resetsAt']
    : isRecord(info)
      ? info['resetsAt']
      : undefined;
  return typeof seconds === 'number' && Number.isFinite(seconds)
    ? seconds * 1000
    : null;
}

/** Classifies by the last assistant or user entry. */
export function classify(entries: readonly unknown[]): Verdict | null {
  const entry = lastTurnEntry(entries);
  if (entry === null) return null;
  if (entry['type'] === 'user') {
    return userText(entry).startsWith(INTERRUPT_MARKER)
      ? 'aborted'
      : 'in-flight';
  }
  if (isUsageLimitStop(entry)) return 'limited';
  const message = entry['message'];
  const stop = isRecord(message) ? message['stop_reason'] : undefined;
  // A stop reason other than tool_use means the model ended its turn
  // (end_turn is the validated case; max_tokens and friends end it too).
  return typeof stop === 'string' && stop !== 'tool_use'
    ? 'finished'
    : 'in-flight';
}

/**
 * A transcript's turn state with the time of its last assistant or user
 * entry. The file's write time is no activity time: the app also writes
 * titles and other records to a transcript long after its last turn.
 */
export type TranscriptSignal = TurnSignal & {
  readonly lastEntryAtMs: EpochMs | null;
};

/** The signal of a transcript that does not exist or could not be read. */
export const UNKNOWN_TURN: TranscriptSignal = {
  turnState: 'unknown',
  transcriptMtimeMs: null,
  lastEntryAtMs: null,
};

/** Throws when the transcript exists but cannot be read; `unknown` when it does not exist. */
export async function readTranscriptTurnState(
  fs: ReadOnlyFs,
  transcriptPath: string,
  nowMs: EpochMs,
  freshnessMs: number = DEFAULT_THRESHOLDS.workingFreshnessMs,
): Promise<TranscriptSignal> {
  const stat = await fs.stat(transcriptPath);
  if (stat === null || !stat.isFile) return UNKNOWN_TURN;
  const entries = parseJsonLines(await fs.readTail(transcriptPath, TAIL_BYTES));
  const verdict = classify(entries);
  const entry = lastTurnEntry(entries);
  const written =
    typeof entry?.['timestamp'] === 'string'
      ? Date.parse(entry['timestamp'])
      : NaN;
  const lastEntryAtMs = Number.isNaN(written) ? null : written;
  if (verdict === 'limited') {
    return {
      turnState: 'limited',
      transcriptMtimeMs: stat.mtimeMs,
      limitResetsAtMs: entry === null ? null : limitResetsAtMs(entry),
      lastEntryAtMs,
    };
  }
  const fresh = nowMs - stat.mtimeMs <= freshnessMs;
  let turnState: TurnState;
  if (verdict === 'finished' || verdict === 'aborted') {
    turnState = verdict;
  } else {
    turnState = verdict === 'in-flight' && fresh ? 'running' : 'unknown';
  }
  return { turnState, transcriptMtimeMs: stat.mtimeMs, lastEntryAtMs };
}

/**
 * Finds `<root>/<encoded cwd>/<cliSessionId>.jsonl`: first by the encoded
 * originCwd and cwd, then by looking in every project directory. The directory
 * listing is read once per locator, so create one locator per read pass.
 */
export class TranscriptLocator {
  private projectDirs: Promise<readonly string[]> | null = null;

  constructor(
    private readonly fs: ReadOnlyFs,
    private readonly root: string,
  ) {}

  /** With `search` false only the folders named after `cwds` are tried, which costs one stat each. */
  async locate(
    cliSessionId: string | null,
    cwds: readonly (string | null)[],
    search = true,
  ): Promise<string | null> {
    // The id becomes part of a path, so anything but a plain id is refused.
    if (cliSessionId === null || !SAFE_SESSION_ID.test(cliSessionId)) {
      return null;
    }
    const file = `${cliSessionId}.jsonl`;
    for (const cwd of cwds) {
      if (cwd === null || cwd === '') continue;
      const candidate = path.win32.join(this.root, encodeProjectDir(cwd), file);
      if ((await this.fs.stat(candidate)) !== null) return candidate;
    }
    if (!search) return null;
    for (const dir of await this.listProjectDirs()) {
      const candidate = path.win32.join(this.root, dir, file);
      if ((await this.fs.stat(candidate)) !== null) return candidate;
    }
    return null;
  }

  private listProjectDirs(): Promise<readonly string[]> {
    this.projectDirs ??= this.fs
      .listDir(this.root)
      .then((entries) =>
        entries.filter((entry) => entry.isDirectory).map((entry) => entry.name),
      );
    return this.projectDirs;
  }
}
