import {
  DEFAULT_THRESHOLDS,
  type ChatSignals,
  type EpochMs,
  type NormalizedPath,
  type ReadOnlyFs,
  type TurnState,
} from '../../../shared/contracts';
import { parseJsonLines } from '../fs';
import { toWindowsPath } from '../paths';

/**
 * Turn state from the tail of a Codex rollout file. The last lifecycle event wins; a turn that claims to be running is only
 * believed while the file is still being written.
 */

export type TurnSignal = Pick<
  ChatSignals,
  'turnState' | 'transcriptMtimeMs' | 'limitResetsAtMs'
>;

const FIRST_TAIL_BYTES = 256 * 1024;
const WIDENED_TAIL_BYTES = 1024 * 1024;

const LIFECYCLE_STATES: Readonly<Record<string, TurnState>> = {
  task_started: 'running',
  task_complete: 'finished',
  turn_aborted: 'aborted',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The state implied by the last `event_msg` lifecycle entry, or null when there is none. */
export function lastLifecycleState(
  entries: readonly unknown[],
): TurnState | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!isRecord(entry) || entry['type'] !== 'event_msg') continue;
    const payload = entry['payload'];
    const kind = isRecord(payload) ? payload['type'] : undefined;
    if (typeof kind === 'string' && Object.hasOwn(LIFECYCLE_STATES, kind)) {
      return LIFECYCLE_STATES[kind] ?? null;
    }
  }
  return null;
}

/**
 * Reads the rollout at `rolloutPath` (already normalized). Throws when the
 * file exists but cannot be read; returns `unknown` when it does not exist.
 */
export async function readRolloutTurnState(
  fs: ReadOnlyFs,
  rolloutPath: NormalizedPath,
  nowMs: EpochMs,
  freshnessMs: number = DEFAULT_THRESHOLDS.workingFreshnessMs,
): Promise<TurnSignal> {
  const windowsPath = toWindowsPath(rolloutPath);
  const stat = await fs.stat(windowsPath);
  if (stat === null || !stat.isFile) {
    return { turnState: 'unknown', transcriptMtimeMs: null };
  }

  let state: TurnState | null = null;
  for (const maxBytes of [FIRST_TAIL_BYTES, WIDENED_TAIL_BYTES]) {
    state = lastLifecycleState(
      parseJsonLines(await fs.readTail(windowsPath, maxBytes)),
    );
    // Widen only when nothing was found and there is more file to look at.
    if (state !== null || stat.sizeBytes <= maxBytes) break;
  }

  const fresh = nowMs - stat.mtimeMs <= freshnessMs;
  const turnState: TurnState =
    state === null || state === 'running'
      ? fresh
        ? 'running'
        : 'unknown'
      : state;
  return { turnState, transcriptMtimeMs: stat.mtimeMs };
}
