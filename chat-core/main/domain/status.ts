import {
  DEFAULT_THRESHOLDS,
  type ChatSignals,
  type ChatStatus,
  type EpochMs,
  type SourceHealth,
  type StatusThresholds,
} from '../../shared/contracts';

export interface StatusInput {
  readonly signals: ChatSignals;
  readonly touchedAtMs: EpochMs;
  readonly nowMs: EpochMs;
  readonly health: Pick<SourceHealth, 'state' | 'lastSuccessAtMs'>;
}

/**
 * True when the chat's values come from a read that has since failed. They are
 * kept (last good read) but drawn as stale rather than hidden.
 */
export function isStale(health: Pick<SourceHealth, 'state'>): boolean {
  return health.state !== 'ok';
}

/**
 * Status precedence, first match wins:
 * unknown, limited, waiting, working, unread, dusty, idle.
 *
 * `unknown` means the source was never read, or the chat's only turn record is
 * missing (`unrecorded`).
 *
 * `limited` means the latest turn stopped and its recorded reset has yet to pass.
 *
 * `waiting` means only that the source itself says the user must act
 * (`needsAction`: Claude's explicit needs_action field or Codex's unanswered
 * structured question cards). Unread is a
 * separate status and never overrides a waiting signal.
 *
 * Freshness boundaries are inclusive; the dusty threshold is exclusive.
 * Unread never outlives the dusty threshold: an old unread chat is dusty.
 */
export function deriveStatus(
  input: StatusInput,
  thresholds: StatusThresholds = DEFAULT_THRESHOLDS,
): ChatStatus {
  const { signals, touchedAtMs, nowMs, health } = input;

  // Never read successfully means we know nothing; a stale chat keeps its status.
  if (health.state !== 'ok' && health.lastSuccessAtMs === null) {
    return 'unknown';
  }
  if (signals.unrecorded) return 'unknown';

  if (
    signals.turnState === 'limited' &&
    (signals.limitResetsAtMs == null || nowMs < signals.limitResetsAtMs)
  )
    return 'limited';
  if (signals.needsAction) return 'waiting';

  const transcriptAgeMs =
    signals.transcriptMtimeMs === null
      ? null
      : nowMs - signals.transcriptMtimeMs;
  if (
    signals.turnState === 'running' &&
    transcriptAgeMs !== null &&
    transcriptAgeMs <= thresholds.workingFreshnessMs
  ) {
    return 'working';
  }

  const ageMs = nowMs - touchedAtMs;
  const dusty = ageMs > thresholds.dustyAfterMs;
  if (dusty) return 'dusty';
  return signals.unread ? 'unread' : 'idle';
}
