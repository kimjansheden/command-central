import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import '../__fixtures__/slowDisk';

import type { RawChat, SourceReadResult } from '../../../shared/contracts';
import {
  assistantEndTurn,
  assistantToolUse,
  assistantUsageLimit,
  transcriptLines,
  USAGE_LIMIT_RESETS_AT_S,
  userToolResult,
  writeClaudeSession,
  type FixtureSession,
} from '../__fixtures__/claudeFixture';
import { PRIVATE_MARKER } from '../__fixtures__/codexFixture';
import { buildClaudeSource, FixedClock } from '../__fixtures__/harness';
import { SpyFs } from '../__fixtures__/spyFs';
import {
  makeTempDir,
  removeTempDirs,
  writeAged,
} from '../__fixtures__/tempDir';
import { createNodeReadOnlyFs } from '../fs';
import { encodeProjectDir } from './transcriptTail';
import { createClaudeSource } from './claudeSource';
import { deriveStatus } from '../../domain/status';

afterEach(removeTempDirs);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();

interface Stores {
  readonly sessions: string;
  readonly transcripts: string;
  readonly spy: SpyFs;
}

async function stores(): Promise<Stores> {
  const base = await makeTempDir();
  const spy = new SpyFs(createNodeReadOnlyFs());
  return {
    sessions: path.join(base, 'sessions'),
    transcripts: path.join(base, 'projects'),
    spy,
  };
}

async function readChats(
  s: Stores,
  clock = new FixedClock(NOW),
): Promise<readonly RawChat[]> {
  const result = await buildClaudeSource(
    s.spy,
    s.sessions,
    s.transcripts,
    clock,
  ).source.read();
  if (!result.ok) throw new Error(result.error);
  return result.chats;
}

const base = (
  id: string,
  extra: Partial<FixtureSession> = {},
): FixtureSession => ({
  sessionId: id,
  cliSessionId: `cli-${id}`,
  cwd: 'C:\\Work\\Repo',
  title: `Title ${id}`,
  createdAt: NOW - 2 * 24 * 60 * MINUTE,
  lastActivityAt: NOW - 3 * 60 * MINUTE,
  lastFocusedAt: NOW - 3 * 60 * MINUTE,
  ...extra,
});

describe('claudeSource.read()', () => {
  it('preserves the bridge session id separately from the Desktop session id', async () => {
    const s = await stores();
    const cliSessionId = '60000000-0000-4000-8000-000000000002';
    await writeClaudeSession(
      s.sessions,
      base('local_bridge-test', { cliSessionId }),
    );
    const chats = await readChats(s);
    expect(chats[0]?.nativeId).toBe('local_bridge-test');
    expect(chats[0]?.cliSessionId).toBe(cliSessionId);
  });

  it('resolves only a unique discovered session file and prunes removed files', async () => {
    const s = await stores();
    const file = await writeClaudeSession(s.sessions, base('local_lookup'));
    const source = createClaudeSource({
      fs: s.spy,
      clock: new FixedClock(NOW),
      sessionRoots: [s.sessions],
      transcriptRoot: s.transcripts,
    });
    expect(source.sessionFileOf('local_lookup')).toBeNull();
    expect((await source.read()).ok).toBe(true);
    expect(source.sessionFileOf('local_lookup')).toBe(file);
    expect(source.sessionFileOf('local_LOOKUP')).toBeNull();
    const duplicate = await writeClaudeSession(
      s.sessions,
      base('local_lookup', { org: 'other-org' }),
    );
    expect((await source.read()).ok).toBe(true);
    expect(source.sessionFileOf('local_lookup')).toBeNull();
    await fsp.unlink(duplicate);
    expect((await source.read()).ok).toBe(true);
    expect(source.sessionFileOf('local_lookup')).toBe(file);
    await fsp.unlink(file);
    expect((await source.read()).ok).toBe(true);
    expect(source.sessionFileOf('local_lookup')).toBeNull();
  });
  it('returns only open sessions, with originCwd before cwd and no private fields', async () => {
    const s = await stores();
    await writeClaudeSession(
      s.sessions,
      base('local_open', {
        originCwd: 'C:\\Work\\Origin',
        cwd: 'C:\\Work\\wt',
      }),
    );
    await writeClaudeSession(
      s.sessions,
      base('local_wsl', { cwd: '/home/example/proj', originCwd: undefined }),
    );
    await writeClaudeSession(
      s.sessions,
      base('local_gone', { isArchived: true }),
    );
    await writeClaudeSession(s.sessions, {
      ...base('local_other_org'),
      account: 'a2',
      org: 'o2',
    });
    await fsp.writeFile(
      path.join(s.sessions, 'acct', 'org', 'not-a-session.json'),
      '{"x":1}',
    );

    const result = await buildClaudeSource(
      s.spy,
      s.sessions,
      s.transcripts,
      new FixedClock(NOW),
    ).source.read();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toBe('claude');
    expect(result.codexProjects).toEqual([]);
    const byId = Object.fromEntries(result.chats.map((c) => [c.nativeId, c]));
    expect(Object.keys(byId).sort()).toEqual([
      'local_open',
      'local_other_org',
      'local_wsl',
    ]);
    expect(byId['local_open']).toMatchObject({
      key: 'claude:local_open',
      source: 'claude',
      title: 'Title local_open',
      cwd: 'c:/work/origin',
      codexProjectId: null,
      codexProjectless: false,
      touchedAtMs: NOW - 3 * 60 * MINUTE,
      createdAtMs: NOW - 2 * 24 * 60 * MINUTE,
    });
    expect(byId['local_wsl']?.cwd).toBe('wsl/ubuntu/home/example/proj');
    expect(JSON.stringify(result)).not.toContain(PRIVATE_MARKER);
  });
});

it('a running Claude turn does not reuse the previous summary action request', async () => {
  const s = await stores();
  await writeClaudeSession(
    s.sessions,
    base('local_action_run', {
      lastActivityAt: NOW - MINUTE,
      postTurnSummary: { needs_action: 'Review the previous result' },
    }),
  );
  await writeAged(
    path.join(
      s.transcripts,
      encodeProjectDir('C:\\Work\\Repo'),
      'cli-local_action_run.jsonl',
    ),
    transcriptLines(assistantToolUse),
    NOW,
    MINUTE,
  );
  const [chat] = await readChats(s);
  expect(chat?.signals).toMatchObject({
    turnState: 'running',
    needsAction: false,
  });
});

describe('Claude action signals', () => {
  it.each([
    ['blocked without an action', { status_category: 'blocked' }, false],
    [
      'review_ready without an action',
      { status_category: 'review_ready', needs_action: '' },
      false,
    ],
    [
      'review_ready with whitespace only',
      { status_category: 'review_ready', needs_action: '   ' },
      false,
    ],
    [
      'review_ready with an explicit action',
      {
        status_category: 'review_ready',
        needs_action: 'Review the proposed change',
      },
      true,
    ],
    [
      'blocked with an explicit action',
      {
        status_category: 'blocked',
        needs_action: 'Choose the target environment',
      },
      true,
    ],
    [
      'a non-empty needs_action',
      { status_category: 'completed', needs_action: 'approve it' },
      true,
    ],
    [
      'completed with an empty needs_action',
      { status_category: 'completed', needs_action: [] },
      false,
    ],
    ['no summary', undefined, false],
  ])('needsAction for %s', async (_label, summary, expected) => {
    const s = await stores();
    await writeClaudeSession(
      s.sessions,
      base('local_a', { postTurnSummary: summary }),
    );
    const [chat] = await readChats(s);
    expect(chat?.signals.needsAction).toBe(expected);
    expect(
      deriveStatus({
        signals: chat!.signals,
        touchedAtMs: chat!.touchedAtMs,
        nowMs: NOW,
        health: { state: 'ok', lastSuccessAtMs: NOW },
      }),
    ).toBe(expected ? 'waiting' : 'idle');
  });
});

describe('claudeSource.read()', () => {
  it('unread is set when activity came after the last focus, and not when focus is later', async () => {
    const s = await stores();
    await writeClaudeSession(
      s.sessions,
      base('local_unseen', {
        lastActivityAt: NOW - 60 * MINUTE,
        lastFocusedAt: NOW - 90 * MINUTE,
      }),
    );
    await writeClaudeSession(
      s.sessions,
      base('local_seen', {
        lastActivityAt: NOW - 60 * MINUTE,
        lastFocusedAt: NOW - 59 * MINUTE,
      }),
    );
    await writeClaudeSession(
      s.sessions,
      base('local_jitter', {
        lastActivityAt: NOW - 60 * MINUTE,
        lastFocusedAt: NOW - 60 * MINUTE - 4000,
      }),
    );
    await writeClaudeSession(
      s.sessions,
      base('local_never_focused', {
        lastActivityAt: NOW - 60 * MINUTE,
        lastFocusedAt: undefined,
      }),
    );
    const chats = await readChats(s);
    const unread = Object.fromEntries(
      chats.map((c) => [c.nativeId, c.signals.unread]),
    );
    expect(unread).toEqual({
      local_unseen: true,
      local_seen: false,
      local_jitter: false,
      local_never_focused: true,
    });
  });
});

describe('claudeSource.read()', () => {
  it('turn state comes from the transcript tail for recently touched sessions only', async () => {
    const s = await stores();
    const recent = {
      lastActivityAt: NOW - MINUTE,
      lastFocusedAt: NOW - 2 * MINUTE,
    };
    await writeClaudeSession(s.sessions, base('local_run', recent));
    await writeClaudeSession(s.sessions, base('local_done', recent));
    await writeClaudeSession(s.sessions, base('local_stale', recent));
    await writeClaudeSession(s.sessions, base('local_nofile', recent));
    // Eight days old: past every window, so the tail is never read.
    await writeClaudeSession(
      s.sessions,
      base('local_old', {
        lastActivityAt: NOW - 8 * DAY,
        lastFocusedAt: NOW - 8 * DAY,
      }),
    );

    const dir = path.join(s.transcripts, encodeProjectDir('C:\\Work\\Repo'));
    await writeAged(
      path.join(dir, 'cli-local_run.jsonl'),
      transcriptLines(assistantEndTurn, assistantToolUse, userToolResult),
      NOW,
      MINUTE,
    );
    await writeAged(
      path.join(dir, 'cli-local_done.jsonl'),
      transcriptLines(assistantToolUse, assistantEndTurn),
      NOW,
      MINUTE,
    );
    await writeAged(
      path.join(dir, 'cli-local_stale.jsonl'),
      transcriptLines(assistantToolUse, userToolResult),
      NOW,
      20 * MINUTE,
    );
    await writeAged(
      path.join(dir, 'cli-local_old.jsonl'),
      transcriptLines(assistantToolUse),
      NOW,
      8 * DAY,
    );

    const chats = await readChats(s);
    const states = Object.fromEntries(
      chats.map((c) => [c.nativeId, c.signals.turnState]),
    );
    expect(states).toEqual({
      local_run: 'running',
      local_done: 'finished',
      local_stale: 'unknown',
      local_nofile: 'unknown',
      local_old: 'finished',
    });
    const byId = Object.fromEntries(chats.map((c) => [c.nativeId, c]));
    expect(byId['local_run']?.signals.transcriptMtimeMs).toBeCloseTo(
      NOW - MINUTE,
      -2,
    );
    // A running session is not "unread" even though activity is newer than the focus.
    expect(byId['local_run']?.signals.unread).toBe(false);
    expect(byId['local_done']?.signals.unread).toBe(true);
    // The old session's transcript was never opened.
    expect(
      s.spy.calls.some(
        (c) => c.op === 'readTail' && c.path.endsWith('cli-local_old.jsonl'),
      ),
    ).toBe(false);
  });

  it('a turn made outside the app is the chat’s activity and outdates the app’s summary', async () => {
    const s = await stores();
    // The app last recorded each chat three hours ago, waiting for the user.
    const waiting = {
      postTurnSummary: {
        status_category: 'blocked',
        needs_action: 'Choose the target environment',
      },
    };
    await writeClaudeSession(s.sessions, base('local_running', waiting));
    await writeClaudeSession(s.sessions, base('local_answered', waiting));
    await writeClaudeSession(s.sessions, base('local_untouched', waiting));
    const dir = path.join(s.transcripts, encodeProjectDir('C:\\Work\\Repo'));
    const at = (ageMs: number) => ({
      timestamp: new Date(NOW - ageMs).toISOString(),
    });
    await writeAged(
      path.join(dir, 'cli-local_running.jsonl'),
      transcriptLines({ ...assistantToolUse, ...at(MINUTE) }),
      NOW,
      MINUTE,
    );
    await writeAged(
      path.join(dir, 'cli-local_answered.jsonl'),
      transcriptLines({ ...assistantEndTurn, ...at(90 * MINUTE) }),
      NOW,
      90 * MINUTE,
    );
    // Written later by the app without a later turn: a title or another record.
    await writeAged(
      path.join(dir, 'cli-local_untouched.jsonl'),
      transcriptLines({ ...assistantEndTurn, ...at(3 * 60 * MINUTE) }),
      NOW,
      90 * MINUTE,
    );

    const byId = Object.fromEntries(
      (await readChats(s)).map((chat) => [chat.nativeId, chat]),
    );
    const status = (id: string) =>
      deriveStatus({
        signals: byId[id]!.signals,
        touchedAtMs: byId[id]!.touchedAtMs,
        nowMs: NOW,
        health: { state: 'ok', lastSuccessAtMs: NOW },
      });
    expect(status('local_running')).toBe('working');
    expect(byId['local_running']?.touchedAtMs).toBe(NOW - MINUTE);
    expect(status('local_answered')).toBe('unread');
    expect(byId['local_answered']?.touchedAtMs).toBe(NOW - 90 * MINUTE);
    expect(status('local_untouched')).toBe('waiting');
    expect(byId['local_untouched']?.touchedAtMs).toBe(NOW - 3 * 60 * MINUTE);
  });

  it('an older session stopped by the usage limit is limited, and its tail is read once per activity', async () => {
    const s = await stores();
    // Both base sessions are three hours old: past the running window, inside the limit window.
    await writeClaudeSession(s.sessions, base('local_limited'));
    await writeClaudeSession(s.sessions, base('local_settled'));
    const dir = path.join(s.transcripts, encodeProjectDir('C:\\Work\\Repo'));
    await writeAged(
      path.join(dir, 'cli-local_limited.jsonl'),
      transcriptLines(assistantToolUse, userToolResult, assistantUsageLimit),
      NOW,
      3 * 60 * MINUTE,
    );
    await writeAged(
      path.join(dir, 'cli-local_settled.jsonl'),
      transcriptLines(assistantToolUse, userToolResult),
      NOW,
      3 * 60 * MINUTE,
    );
    const source = buildClaudeSource(
      s.spy,
      s.sessions,
      s.transcripts,
      new FixedClock(NOW),
    ).source;
    const signals = async () => {
      const result = await source.read();
      if (!result.ok) throw new Error(result.error);
      return Object.fromEntries(
        result.chats.map((chat) => [chat.nativeId, chat.signals]),
      );
    };
    const tailReads = (): number =>
      s.spy.calls.filter((c) => c.op === 'readTail').length;

    const first = await signals();
    expect(first['local_limited']?.turnState).toBe('limited');
    expect(first['local_limited']?.limitResetsAtMs).toBe(
      USAGE_LIMIT_RESETS_AT_S * 1000,
    );
    // An unfinished tail this old is not running; it stays as it was.
    expect(first['local_settled']?.turnState).toBe('finished');
    expect(tailReads()).toBe(2);

    await signals();
    expect(tailReads()).toBe(2);

    // New activity (here, the retry) makes the tail worth reading again.
    await writeClaudeSession(
      s.sessions,
      base('local_limited', { lastActivityAt: NOW - 2 * 60 * MINUTE }),
    );
    await signals();
    expect(tailReads()).toBe(3);
  });

  it('re-reads only session files that changed', async () => {
    const s = await stores();
    const file = await writeClaudeSession(s.sessions, base('local_a'));
    await writeClaudeSession(s.sessions, base('local_b'));
    const source = buildClaudeSource(
      s.spy,
      s.sessions,
      s.transcripts,
      new FixedClock(NOW),
    ).source;
    expect(await source.hasChanged()).toBe(true);
    await source.read();
    expect(await source.hasChanged()).toBe(false);
    const reads = (): number =>
      s.spy.calls.filter((c) => c.op === 'readText').length;
    expect(reads()).toBe(2);

    await fsp.writeFile(
      file,
      JSON.stringify({ sessionId: 'local_a', title: 'Renamed here' }),
    );
    expect(await source.hasChanged()).toBe(true);
    await source.read();
    expect(reads()).toBe(3);
  });
});

describe('claudeSource failures', () => {
  function failedRead(result: SourceReadResult): string {
    expect(result.ok).toBe(false);
    return result.ok ? '' : result.error;
  }

  it('a malformed session file fails the read instead of silently dropping the chat', async () => {
    const s = await stores();
    await writeClaudeSession(s.sessions, base('local_ok'));
    await fsp.writeFile(
      path.join(s.sessions, 'acct', 'org', 'local_bad.json'),
      `{"title":"${PRIVATE_MARKER}`,
    );
    const result = await buildClaudeSource(
      s.spy,
      s.sessions,
      s.transcripts,
    ).source.read();
    const error = failedRead(result);
    expect(error).toMatch(/local_bad\.json/);
    expect(error).not.toContain(PRIVATE_MARKER);
  });

  it('a missing session root is a failure, not an empty list', async () => {
    const s = await stores();
    failedRead(
      await buildClaudeSource(s.spy, s.sessions, s.transcripts).source.read(),
    );
  });
});
