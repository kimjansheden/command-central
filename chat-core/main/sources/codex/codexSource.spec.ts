import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import '../__fixtures__/slowDisk';

import type { SourceReadResult } from '../../../shared/contracts';
import {
  createCodexFixture,
  PRIVATE_MARKER,
  rolloutLines,
  writeTurnHistory,
  writeHistoryItems,
  type CodexFixture,
} from '../__fixtures__/codexFixture';
import { buildCodexSource, FIXTURE_HOST_KEY } from '../__fixtures__/harness';
import { failingFs } from '../__fixtures__/spyFs';
import {
  makeTempDir,
  removeTempDirs,
  writeAged,
} from '../__fixtures__/tempDir';

const fixtures: CodexFixture[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) fixture.close();
  await removeTempDirs();
});

const NOW = Date.now();
const MINUTE = 60_000;

function expectOk(
  result: SourceReadResult,
): Extract<SourceReadResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected ok, got: ${result.error}`);
  return result;
}

describe('codexSource timestamp precision', () => {
  it.each([
    ['inProgress', 'task_complete', 'running'],
    ['completed', 'task_started', 'finished'],
    ['interrupted', 'task_started', 'aborted'],
  ])(
    'uses recorded %s when a frozen rollout shares its second',
    async (status, lifecycle, expected) => {
      const dir = await makeTempDir();
      const rollout = path.join(dir, 'inherited.jsonl');
      const startedAtMs = Math.floor((NOW - 45 * MINUTE) / 1000) * 1000;
      await writeAged(rollout, rolloutLines(lifecycle), startedAtMs + 500, 0);
      fixtures.push(
        await createCodexFixture(dir, {
          hostKey: FIXTURE_HOST_KEY,
          threads: [
            { id: 'inherited', updatedAtMs: NOW, rolloutPath: rollout },
          ],
        }),
      );
      writeTurnHistory(dir, [
        { threadId: 'inherited', status, atMs: startedAtMs },
      ]);
      const result = expectOk(await buildCodexSource(dir).source.read());
      expect(result.chats[0]?.signals.turnState).toBe(expected);
    },
  );
});

describe('codexSource pending questions', () => {
  it('keeps an unanswered native question actionable after the rollout-tail activity window', async () => {
    const dir = await makeTempDir();
    const fixture = await createCodexFixture(dir, {
      hostKey: FIXTURE_HOST_KEY,
      threads: [{ id: 'pending', updatedAtMs: NOW - 120 * MINUTE }],
    });
    fixtures.push(fixture);
    writeTurnHistory(dir, [
      { threadId: 'pending', status: 'completed', atMs: NOW - 120 * MINUTE },
    ]);
    writeHistoryItems(dir, [
      {
        threadId: 'pending',
        turnOrdinal: 0,
        item: {
          type: 'agentMessage',
          id: 'synthetic-question',
          questions: [{ title: 'Choose a direction' }],
        },
      },
    ]);
    const result = expectOk(await buildCodexSource(dir).source.read());
    expect(result.chats[0]?.signals).toMatchObject({
      turnState: 'finished',
      needsAction: true,
    });
  });
});

describe('codexSource.read()', () => {
  it('returns exactly the open top-level threads and resolves project ids through the legacy map', async () => {
    const dir = await makeTempDir();
    const rolloutDir = await makeTempDir();
    const activeRollout = path.join(rolloutDir, 'active.jsonl');
    await writeAged(activeRollout, rolloutLines('task_started'), NOW, MINUTE);
    const fixture = await createCodexFixture(dir, {
      hostKey: FIXTURE_HOST_KEY,
      threads: [
        // Open, no project_id: assigned in global state through the legacy map.
        {
          id: 'legacy',
          title: 'Legacy',
          cwd: '\\\\?\\C:\\Work\\One',
          updatedAtMs: NOW - 90 * MINUTE,
          recencyAtMs: NOW - 120 * MINUTE,
        },
        // Open, own project_id, unread, touched just now with a live rollout.
        {
          id: 'own',
          cwd: '/mnt/c/Work/Two',
          projectId: 'p-direct',
          createdAtMs: 5,
          updatedAtMs: NOW - MINUTE,
          recencyAtMs: NOW - 2 * MINUTE,
          rolloutPath: `\\\\?\\${activeRollout}`,
        },
        // Open, thread_source null counts as a user thread; flagged projectless.
        {
          id: 'loose',
          threadSource: null,
          updatedAtMs: NOW - 3 * 24 * 60 * MINUTE,
          recencyAtMs: NOW - 2 * 24 * 60 * MINUTE,
        },
        { id: 'archived', archived: true },
        { id: 'sub', threadSource: 'subagent' },
        { id: 'guard', threadSource: 'guardian_review' },
      ],
      projects: [
        {
          id: 'p-current',
          name: 'Current',
          roots: ['C:\\Work\\One', 'C:\\Work\\Other'],
        },
      ],
      assignments: { legacy: 'legacy-p', archived: 'legacy-p' },
      legacyMap: { 'legacy-p': 'p-current' },
      projectless: ['loose'],
      unread: ['own'],
    });
    fixtures.push(fixture);
    const { source } = buildCodexSource(dir);
    const result = expectOk(await source.read());

    // The fixture's writer is still open, so this also proves the WAL was copied.
    expect((await fsp.stat(`${fixture.dbPath}-wal`)).size).toBeGreaterThan(0);

    expect(result.source).toBe('codex');
    expect(result.chats.map((c) => c.nativeId).sort()).toEqual([
      'legacy',
      'loose',
      'own',
    ]);
    const byId = Object.fromEntries(result.chats.map((c) => [c.nativeId, c]));

    expect(byId['legacy']).toMatchObject({
      key: 'codex:legacy',
      source: 'codex',
      title: 'Legacy',
      cwd: 'c:/work/one',
      codexProjectId: 'p-current',
      codexProjectless: false,
      touchedAtMs: NOW - 90 * MINUTE,
      signals: {
        turnState: 'finished',
        transcriptMtimeMs: null,
        needsAction: false,
        unread: false,
      },
    });
    expect(byId['own']).toMatchObject({
      cwd: 'c:/work/two',
      codexProjectId: 'p-direct',
      createdAtMs: 5,
      touchedAtMs: NOW - MINUTE,
      signals: { turnState: 'running', needsAction: false, unread: true },
    });
    expect(byId['loose']).toMatchObject({
      title: '',
      cwd: null,
      codexProjectId: null,
      codexProjectless: true,
      touchedAtMs: NOW - 2 * 24 * 60 * MINUTE,
    });

    expect(result.codexProjects).toEqual([
      {
        id: 'p-current',
        name: 'Current',
        roots: ['c:/work/one', 'c:/work/other'],
      },
    ]);
    // Neither private column nor private global-state key can surface.
    expect(JSON.stringify(result)).not.toContain(PRIVATE_MARKER);
  });
});

describe('codexSource.read()', () => {
  it('an empty but healthy database is a successful empty read, not a failure', async () => {
    const dir = await makeTempDir();
    fixtures.push(
      await createCodexFixture(dir, { hostKey: FIXTURE_HOST_KEY, threads: [] }),
    );
    const result = expectOk(await buildCodexSource(dir).source.read());
    expect(result.chats).toEqual([]);
  });

  it('an unreadable rollout degrades one chat to unknown and does not fail the read', async () => {
    const dir = await makeTempDir();
    const rolloutDir = await makeTempDir();
    await writeAged(
      path.join(rolloutDir, 'r.jsonl'),
      rolloutLines('task_started'),
      NOW,
      0,
    );
    fixtures.push(
      await createCodexFixture(dir, {
        hostKey: FIXTURE_HOST_KEY,
        threads: [
          {
            id: 'a',
            updatedAtMs: NOW,
            rolloutPath: path.join(rolloutDir, 'r.jsonl'),
          },
          {
            id: 'b',
            updatedAtMs: NOW,
            rolloutPath: path.join(rolloutDir, 'missing.jsonl'),
          },
          { id: 'c', updatedAtMs: NOW, rolloutPath: null },
        ],
      }),
    );
    // Reading r.jsonl is denied (access denied is unknown, never "finished").
    const { source } = buildCodexSource(dir, {
      wrapFs: (fs) => failingFs(fs, (p) => p.endsWith('r.jsonl')),
    });
    const result = expectOk(await source.read());
    expect(result.chats.map((c) => [c.nativeId, c.signals.turnState])).toEqual([
      ['a', 'unknown'],
      ['b', 'unknown'],
      ['c', 'unknown'],
    ]);
  });

  it('the recorded turn or the rollout tail decides, whichever was written last', async () => {
    const dir = await makeTempDir();
    const rolloutDir = await makeTempDir();
    // Written once at creation: claims the first turn and then goes quiet.
    const stale = path.join(rolloutDir, 'stale.jsonl');
    await writeAged(stale, rolloutLines('task_started'), NOW, 40 * MINUTE);
    // Written a minute ago and claiming a turn in progress.
    const fresh = path.join(rolloutDir, 'fresh.jsonl');
    await writeAged(fresh, rolloutLines('task_started'), NOW, MINUTE);
    fixtures.push(
      await createCodexFixture(dir, {
        hostKey: FIXTURE_HOST_KEY,
        threads: [
          { id: 'paginated', updatedAtMs: NOW - MINUTE, rolloutPath: stale },
          { id: 'done', updatedAtMs: NOW - MINUTE, rolloutPath: fresh },
          { id: 'hung', updatedAtMs: NOW - 20 * MINUTE, rolloutPath: stale },
          { id: 'rollout', updatedAtMs: NOW - MINUTE, rolloutPath: fresh },
          { id: 'legacy', updatedAtMs: NOW - MINUTE, rolloutPath: fresh },
        ],
      }),
    );
    writeTurnHistory(dir, [
      { threadId: 'paginated', status: 'completed', atMs: NOW - 5 * MINUTE },
      { threadId: 'paginated', status: 'inProgress', atMs: NOW - 2 * MINUTE },
      { threadId: 'done', status: 'completed', atMs: NOW - MINUTE / 2 },
      { threadId: 'hung', status: 'inProgress', atMs: NOW - 25 * MINUTE },
      { threadId: 'rollout', status: 'interrupted', atMs: NOW - 30 * MINUTE },
    ]);
    const result = expectOk(await buildCodexSource(dir).source.read());
    expect(
      Object.fromEntries(
        result.chats.map((c) => [c.nativeId, c.signals.turnState]),
      ),
    ).toEqual({
      // The rollout stopped at creation; the history holds the open turn.
      paginated: 'running',
      // The turn completed after the rollout's last write.
      done: 'finished',
      // A turn left in progress by a thread nobody updates is not believed.
      hung: 'unknown',
      // The rollout was written after the history's latest turn.
      rollout: 'running',
      // No recorded turn: the rollout tail decides.
      legacy: 'running',
    });
  });

  it('an unreadable turn history leaves the rollout tails in charge', async () => {
    const dir = await makeTempDir();
    const rolloutDir = await makeTempDir();
    const rollout = path.join(rolloutDir, 'r.jsonl');
    await writeAged(rollout, rolloutLines('task_started'), NOW, MINUTE);
    fixtures.push(
      await createCodexFixture(dir, {
        hostKey: FIXTURE_HOST_KEY,
        threads: [{ id: 'a', updatedAtMs: NOW, rolloutPath: rollout }],
      }),
    );
    await fsp.writeFile(
      path.join(dir, 'thread_history_1.sqlite'),
      'not a database '.repeat(200),
    );
    const result = expectOk(await buildCodexSource(dir).source.read());
    expect(result.chats[0]?.signals.turnState).toBe('running');
  });

  it('hasChanged() is true until the first read, false after, and true again when the database changes', async () => {
    const dir = await makeTempDir();
    const fixture = await createCodexFixture(dir, {
      hostKey: FIXTURE_HOST_KEY,
      threads: [{ id: 'a' }],
    });
    fixtures.push(fixture);
    const { source } = buildCodexSource(dir);
    expect(await source.hasChanged()).toBe(true);
    expectOk(await source.read());
    expect(await source.hasChanged()).toBe(false);

    // Touch the global state: its own signature changes.
    await fsp.appendFile(fixture.globalStatePath, ' ');
    expect(await source.hasChanged()).toBe(true);
  });

  it('concurrent read() calls share one result', async () => {
    const dir = await makeTempDir();
    fixtures.push(
      await createCodexFixture(dir, {
        hostKey: FIXTURE_HOST_KEY,
        threads: [{ id: 'a' }],
      }),
    );
    const { source } = buildCodexSource(dir);
    const [first, second] = await Promise.all([source.read(), source.read()]);
    expect(first).toBe(second);
  });
});
