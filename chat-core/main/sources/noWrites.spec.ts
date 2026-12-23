import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import './__fixtures__/slowDisk';

import {
  assistantEndTurn,
  transcriptLines,
  writeClaudeSession,
} from './__fixtures__/claudeFixture';
import {
  createCodexFixture,
  rolloutLines,
  writeTurnHistory,
  type CodexFixture,
} from './__fixtures__/codexFixture';
import {
  buildClaudeSource,
  buildCodexSource,
  FIXTURE_HOST_KEY,
  FixedClock,
} from './__fixtures__/harness';
import { fingerprintTree, SpyFs } from './__fixtures__/spyFs';
import { makeTempDir, removeTempDirs, writeAged } from './__fixtures__/tempDir';
import { createNodeReadOnlyFs } from './fs';
import { encodeProjectDir } from './claude/transcriptTail';

/**
 * Read-only guarantee: both adapters run against fixture stores whose Codex
 * database has its writer open, as Codex Desktop does. Afterwards every
 * fixture file has the same SHA-256, size and mtime, except SQLite's own
 * read marks in `-shm`, which any reader of a WAL database updates. No file
 * is added or removed, and the adapters made only reading filesystem calls.
 */

const fixtures: CodexFixture[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) fixture.close();
  await removeTempDirs();
});

const NOW = Date.now();
const MINUTE = 60_000;

interface World {
  readonly root: string;
  readonly codexDir: string;
  readonly claudeSessions: string;
  readonly claudeTranscripts: string;
}

async function buildWorld(): Promise<World> {
  const root = await makeTempDir();
  const codexDir = path.join(root, 'codex-home');
  const claudeSessions = path.join(root, 'claude', 'claude-code-sessions');
  const claudeTranscripts = path.join(root, 'claude-home', 'projects');

  const rollout = path.join(root, 'rollouts', 'active.jsonl');
  await writeAged(rollout, rolloutLines('task_started'), NOW, MINUTE);
  const fixture = await createCodexFixture(codexDir, {
    hostKey: FIXTURE_HOST_KEY,
    threads: [
      {
        id: 'a',
        cwd: 'C:\\w\\a',
        updatedAtMs: NOW - MINUTE,
        rolloutPath: rollout,
      },
      { id: 'b', updatedAtMs: NOW - 5 * 24 * 60 * MINUTE },
    ],
    projects: [{ id: 'p', name: 'P', roots: ['C:\\w\\a'] }],
    unread: ['a'],
  });
  fixtures.push(fixture);
  // The live history database is opened read-only; the fingerprints prove it stays unchanged.
  writeTurnHistory(codexDir, [
    { threadId: 'a', status: 'completed', atMs: NOW },
  ]);

  await writeClaudeSession(claudeSessions, {
    sessionId: 'local_x',
    cliSessionId: 'cli-x',
    cwd: 'C:\\w\\a',
    lastActivityAt: NOW - MINUTE,
    lastFocusedAt: NOW - 2 * MINUTE,
  });
  await writeAged(
    path.join(claudeTranscripts, encodeProjectDir('C:\\w\\a'), 'cli-x.jsonl'),
    transcriptLines(assistantEndTurn),
    NOW,
    MINUTE,
  );
  return { root, codexDir, claudeSessions, claudeTranscripts };
}

/** SQLite's shared-memory file holds read marks that every reader updates. */
const isReadMarks = (file: string): boolean => file.endsWith('-shm');

async function fingerprints(world: World): ReturnType<typeof fingerprintTree> {
  return fingerprintTree(world.root);
}

/** Runs everything the app does on a refresh, once. */
async function runEverything(
  world: World,
): Promise<{ codexSpy: SpyFs; claudeSpy: SpyFs }> {
  const clock = new FixedClock(NOW);
  const codex = buildCodexSource(world.codexDir, { clock });
  const codexResult = await codex.source.read();
  expect(codexResult.ok && codexResult.chats.length).toBe(2);
  // The history's newer turn overrode the rollout tail, so the history
  // database was really read and the fingerprint check has teeth.
  expect(
    codexResult.ok &&
      codexResult.chats.find((chat) => chat.nativeId === 'a')?.signals
        .turnState,
  ).toBe('finished');
  await codex.source.hasChanged();

  const claudeSpy = new SpyFs(createNodeReadOnlyFs());
  const claudeResult = await buildClaudeSource(
    claudeSpy,
    world.claudeSessions,
    world.claudeTranscripts,
    clock,
  ).source.read();
  expect(claudeResult.ok && claudeResult.chats.length).toBe(1);

  return { codexSpy: codex.spy, claudeSpy };
}

// Building the fixture world touches SQLite and a few dozen files; endpoint
// security on a workstation can make that slower than the 5 s default.
describe('read-only guarantee', { timeout: 30_000 }, () => {
  it('leaves every fixture file but the read marks byte-for-byte, size and mtime unchanged', async () => {
    const world = await buildWorld();
    const before = await fingerprints(world);
    expect(before.size).toBeGreaterThan(5);
    // The Codex database is read with its writer open, so its WAL and read marks exist.
    expect([...before.keys()].some(isReadMarks)).toBe(true);
    await runEverything(world);
    const after = await fingerprints(world);
    // Nothing is added or removed anywhere in the stores.
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [file, fingerprint] of before) {
      if (!isReadMarks(file))
        expect(after.get(file), file).toEqual(fingerprint);
    }
  });

  it('makes only reading filesystem calls', async () => {
    const world = await buildWorld();
    const { codexSpy, claudeSpy } = await runEverything(world);
    const reads = new Set([
      'stat',
      'readText',
      'readBytes',
      'readTail',
      'readChunkBefore',
      'listDir',
    ]);
    for (const spy of [codexSpy, claudeSpy]) {
      expect(spy.calls.length).toBeGreaterThan(0);
      expect(spy.calls.filter((call) => !reads.has(call.op))).toEqual([]);
    }
    // The Codex adapter reads its database in place and keeps no copy elsewhere.
    expect(
      codexSpy.calls.some((call) => call.path.endsWith('state_5.sqlite')),
    ).toBe(true);
  });
});
