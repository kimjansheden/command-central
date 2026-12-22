import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { RawChat } from '../../../shared/contracts';
import {
  assistantEndTurn,
  assistantToolUse,
  assistantUsageLimit,
  transcriptLines,
  USAGE_LIMIT_RESETS_AT_S,
} from '../__fixtures__/claudeFixture';
import { FixedClock } from '../__fixtures__/harness';
import { SpyFs } from '../__fixtures__/spyFs';
import {
  makeTempDir,
  removeTempDirs,
  writeAged,
} from '../__fixtures__/tempDir';
import { createNodeReadOnlyFs } from '../fs';
import type { ClaudeSessionRecord } from './sessionFile';
import { createStartedClaudeSource } from './startedSource';
import { encodeProjectDir } from './transcriptTail';

afterEach(removeTempDirs);

const SESSION = '10000000-0000-4000-8000-000000000001';
const FOLDER = 'C:\\Example\\Project';
const MINUTE = 60_000;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 30);

function session(patch: Partial<ClaudeSessionRecord> = {}) {
  return {
    sessionId: SESSION,
    cliSessionId: SESSION,
    cwd: FOLDER,
    originCwd: null,
    title: 'Synthetic start',
    isArchived: false,
    createdAtMs: NOW - 20 * DAY,
    lastActivityAtMs: NOW - 20 * DAY,
    lastFocusedAtMs: null,
    statusCategory: null,
    hasNeedsAction: false,
    ...patch,
  };
}

/** A source for `records` over an empty transcript root, with its filesystem calls recorded. */
async function fixture(records: ClaudeSessionRecord[] = [session()]) {
  const root = await makeTempDir();
  const spy = new SpyFs(createNodeReadOnlyFs());
  const source = createStartedClaudeSource({
    fs: spy,
    clock: new FixedClock(NOW),
    transcriptRoot: root,
    sessions: () => Promise.resolve(records),
  });
  const write = (entry: Record<string, unknown>, ageMs: number) =>
    writeAged(
      path.join(root, encodeProjectDir(FOLDER), `${SESSION}.jsonl`),
      transcriptLines({
        ...entry,
        timestamp: new Date(NOW - ageMs).toISOString(),
      }),
      NOW,
      ageMs,
    );
  const read = async (): Promise<readonly RawChat[]> => {
    const result = await source.read();
    if (!result.ok) throw new Error(result.error);
    return result.chats;
  };
  return { root, spy, source, write, read };
}

describe('sessions the host application started', () => {
  it('takes identity and title from the record, and the turn and last activity from the transcript', async () => {
    const { write, read } = await fixture();
    await write(assistantToolUse, MINUTE);
    expect(await read()).toMatchObject([
      {
        key: `claude-cli:${SESSION}`,
        source: 'claude-cli',
        nativeId: SESSION,
        cliSessionId: SESSION,
        title: 'Synthetic start',
        cwd: 'c:/example/project',
        touchedAtMs: NOW - MINUTE,
        signals: { turnState: 'running', unrecorded: false },
      },
    ]);
  });

  it('keeps the last activity of a chat that has been quiet for weeks', async () => {
    const { write, read } = await fixture();
    await write(assistantEndTurn, 9 * DAY);
    expect(await read()).toMatchObject([
      {
        touchedAtMs: NOW - 9 * DAY,
        signals: { turnState: 'finished', unread: false },
      },
    ]);
  });

  it('reports a usage-limit stop with its reset time', async () => {
    const { write, read } = await fixture();
    await write(assistantUsageLimit, MINUTE);
    expect((await read())[0]?.signals).toMatchObject({
      turnState: 'limited',
      limitResetsAtMs: USAGE_LIMIT_RESETS_AT_S * 1000,
    });
  });

  it('finds the transcript in another project folder', async () => {
    const { root, read } = await fixture();
    await writeAged(
      path.join(root, 'elsewhere', `${SESSION}.jsonl`),
      transcriptLines(assistantEndTurn),
      NOW,
      MINUTE,
    );
    expect((await read())[0]?.signals.unrecorded).toBe(false);
  });

  it('lists a chat whose transcript is missing or unreadable, with an unknown state', async () => {
    const { root, source, read } = await fixture();
    const unknown = [
      {
        key: `claude-cli:${SESSION}`,
        touchedAtMs: NOW - 20 * DAY,
        signals: { turnState: 'unknown', unrecorded: true },
      },
    ];
    expect(await read()).toMatchObject(unknown);
    await fsp.rm(root, { recursive: true });
    expect((await source.read()).ok).toBe(true);
    expect(await read()).toMatchObject(unknown);
  });

  it('never lists other sessions in the transcript store', async () => {
    const { write, read } = await fixture([]);
    await write(assistantEndTurn, MINUTE);
    expect(await read()).toEqual([]);
  });

  it('reads a settled transcript once per version', async () => {
    const { spy, write, read } = await fixture();
    const tails = () => spy.calls.filter((call) => call.op === 'readTail');
    await write(assistantEndTurn, 2 * MINUTE);
    await read();
    await read();
    expect(tails()).toHaveLength(1);
    await write(assistantToolUse, MINUTE);
    expect((await read())[0]?.signals.turnState).toBe('running');
    expect(tails()).toHaveLength(2);
  });

  it('is a failed source, not an empty one, when its records cannot be read', async () => {
    const source = createStartedClaudeSource({
      fs: createNodeReadOnlyFs(),
      clock: new FixedClock(NOW),
      transcriptRoot: await makeTempDir(),
      sessions: () => Promise.reject(new Error('synthetic failure')),
    });
    expect(await source.read()).toMatchObject({
      ok: false,
      source: 'claude-cli',
      attemptedAtMs: NOW,
    });
  });
});
