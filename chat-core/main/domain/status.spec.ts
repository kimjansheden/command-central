import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS, type ChatSignals } from '../../shared/contracts';
import { deriveStatus, isStale, type StatusInput } from './status';
import {
  DAY_MS,
  MINUTE_MS,
  NOW,
  QUIET_SIGNALS,
} from '../sources/__fixtures__/statusFixture';

const OK = { state: 'ok', lastSuccessAtMs: NOW } as const;

function status(
  signals: Partial<ChatSignals> = {},
  overrides: Partial<Omit<StatusInput, 'signals'>> = {},
) {
  return deriveStatus({
    signals: { ...QUIET_SIGNALS, ...signals },
    touchedAtMs: NOW - DAY_MS,
    nowMs: NOW,
    health: OK,
    ...overrides,
  });
}

describe('deriveStatus: one case per branch', () => {
  it('unknown: source not ok and never read successfully', () => {
    expect(
      status({}, { health: { state: 'never-read', lastSuccessAtMs: null } }),
    ).toBe('unknown');
    expect(
      status({}, { health: { state: 'unreadable', lastSuccessAtMs: null } }),
    ).toBe('unknown');
  });

  it('unknown wins over every other signal', () => {
    expect(
      status(
        { needsAction: true, turnState: 'running', transcriptMtimeMs: NOW },
        { health: { state: 'unreadable', lastSuccessAtMs: null } },
      ),
    ).toBe('unknown');
  });

  it('unknown: the only turn record of the chat is missing', () => {
    expect(status({ unrecorded: true })).toBe('unknown');
    expect(status({ unrecorded: false })).toBe('idle');
  });

  it('a stale chat (last good read exists) keeps its status', () => {
    const health = {
      state: 'unreadable',
      lastSuccessAtMs: NOW - 1000,
    } as const;
    expect(status({ needsAction: true }, { health })).toBe('waiting');
    expect(isStale(health)).toBe(true);
    expect(isStale(OK)).toBe(false);
  });

  it('working: running turn with a fresh transcript', () => {
    expect(status({ turnState: 'running', transcriptMtimeMs: NOW })).toBe(
      'working',
    );
  });

  it('an explicit pending question stays visible while background work continues', () => {
    expect(
      status({
        turnState: 'running',
        transcriptMtimeMs: NOW,
        needsAction: true,
        unread: true,
      }),
    ).toBe('waiting');
  });

  it('a running turn without a known transcript time is not working', () => {
    expect(status({ turnState: 'running', transcriptMtimeMs: null })).toBe(
      'idle',
    );
  });

  it.each(['finished', 'aborted', 'unknown'] as const)(
    'a %s turn is not working',
    (turnState) => {
      expect(status({ turnState, transcriptMtimeMs: NOW })).toBe('idle');
    },
  );

  it('waiting: needsAction', () => {
    expect(status({ needsAction: true })).toBe('waiting');
  });

  it('limited: a usage-limit stop beats waiting and unread, at any transcript age', () => {
    expect(
      status({
        turnState: 'limited',
        transcriptMtimeMs: NOW - 5 * 60 * 60_000,
        needsAction: true,
        unread: true,
      }),
    ).toBe('limited');
  });

  it('unread: unread and recent is its own status, not waiting', () => {
    expect(status({ unread: true })).toBe('unread');
  });

  it('expires a recorded usage-limit badge at its reset time without inventing activity', () => {
    expect(status({ turnState: 'limited', limitResetsAtMs: NOW + 1 })).toBe(
      'limited',
    );
    expect(status({ turnState: 'limited', limitResetsAtMs: NOW })).toBe('idle');
    expect(
      status({ turnState: 'limited', limitResetsAtMs: NOW - 1, unread: true }),
    ).toBe('unread');
  });

  it('waiting beats unread: needsAction and unread together wait', () => {
    expect(status({ needsAction: true, unread: true })).toBe('waiting');
  });

  it('working beats unread', () => {
    expect(
      status({ turnState: 'running', transcriptMtimeMs: NOW, unread: true }),
    ).toBe('working');
  });

  it('dusty: older than 14 days and quiet', () => {
    expect(status({}, { touchedAtMs: NOW - 20 * DAY_MS })).toBe('dusty');
  });

  it('idle: recent and quiet', () => {
    expect(status()).toBe('idle');
  });
});

describe('deriveStatus: boundaries', () => {
  const fresh = DEFAULT_THRESHOLDS.workingFreshnessMs;
  const running = (ageMs: number) =>
    status({ turnState: 'running', transcriptMtimeMs: NOW - ageMs });

  it('freshness is exactly 15 minutes, inclusive', () => {
    expect(fresh).toBe(15 * MINUTE_MS);
    expect(running(fresh - 1)).toBe('working');
    expect(running(fresh)).toBe('working');
    expect(running(fresh + 1)).toBe('idle');
  });

  it('a transcript timestamp slightly in the future still counts as fresh', () => {
    expect(running(-5_000)).toBe('working');
  });

  const dusty = DEFAULT_THRESHOLDS.dustyAfterMs;
  it('dusty starts after exactly 14 days', () => {
    expect(dusty).toBe(14 * DAY_MS);
    expect(status({}, { touchedAtMs: NOW - dusty })).toBe('idle');
    expect(status({}, { touchedAtMs: NOW - dusty - 1 })).toBe('dusty');
  });

  it('unread is unread at exactly 14 days and dusty beyond', () => {
    expect(status({ unread: true }, { touchedAtMs: NOW - dusty })).toBe(
      'unread',
    );
    expect(status({ unread: true }, { touchedAtMs: NOW - dusty - 1 })).toBe(
      'dusty',
    );
    expect(status({ unread: true }, { touchedAtMs: NOW - 15 * DAY_MS })).toBe(
      'dusty',
    );
  });

  it('needsAction still waits at any age (the source says the user must act)', () => {
    expect(
      status({ needsAction: true }, { touchedAtMs: NOW - 20 * DAY_MS }),
    ).toBe('waiting');
  });

  it('the 30-day storage threshold does not change status', () => {
    expect(status({}, { touchedAtMs: NOW - 31 * DAY_MS })).toBe('dusty');
  });

  it('honours custom thresholds', () => {
    const thresholds = { ...DEFAULT_THRESHOLDS, dustyAfterMs: 1000 };
    expect(
      deriveStatus(
        {
          signals: QUIET_SIGNALS,
          touchedAtMs: NOW - 1001,
          nowMs: NOW,
          health: OK,
        },
        thresholds,
      ),
    ).toBe('dusty');
  });
});
