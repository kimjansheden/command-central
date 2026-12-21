/** Invented metadata for repeatable source and domain tests. */
import type { ChatSignals } from '../../../shared/contracts';

export const DAY_MS = 86_400_000;

export const MINUTE_MS = 60_000;

/** A fixed "now" so every test is reproducible. */
export const NOW = Date.UTC(2030, 0, 15, 12, 0, 0);

export const QUIET_SIGNALS: ChatSignals = {
  turnState: 'finished',
  transcriptMtimeMs: null,
  needsAction: false,
  unread: false,
};
