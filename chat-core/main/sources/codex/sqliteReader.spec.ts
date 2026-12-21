import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';
import '../__fixtures__/slowDisk';

import { createCodexFixture } from '../__fixtures__/codexFixture';
import { FIXTURE_HOST_KEY } from '../__fixtures__/harness';
import { makeTempDir, removeTempDirs } from '../__fixtures__/tempDir';
import { createCodexDbReader } from './sqliteReader';

afterEach(removeTempDirs);

it('reads explicit spawn edges from the snapshot without exposing unrelated columns', async () => {
  const dir = await makeTempDir();
  const fixture = await createCodexFixture(dir, {
    hostKey: FIXTURE_HOST_KEY,
    threads: [],
  });
  fixture.close();
  const db = new DatabaseSync(fixture.dbPath);
  db.exec(
    "CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT, status TEXT); INSERT INTO thread_spawn_edges VALUES ('synthetic-parent', 'synthetic-child', 'synthetic-status');",
  );
  db.close();
  const snapshot = await createCodexDbReader(false, true).read(fixture.dbPath);
  expect(snapshot.spawnEdges).toEqual([
    { parent: 'synthetic-parent', child: 'synthetic-child' },
  ]);
});

describe('CodexDbReader', () => {
  it('reads only the contract columns, from a cleanly closed database', async () => {
    const dir = await makeTempDir();
    const fixture = await createCodexFixture(dir, {
      hostKey: FIXTURE_HOST_KEY,
      threads: [
        {
          id: 't1',
          title: 'Title one',
          firstUserMessage: 'PRIVATE-FIXTURE-VALUE-DO-NOT-LEAK',
          cwd: 'C:\\w\\one',
          rolloutPath: 'C:\\r\\1.jsonl',
          projectId: 'p1',
          threadSource: 'subagent',
          createdAtMs: 10,
          updatedAtMs: 20,
          recencyAtMs: 30,
        },
        { id: 't2', archived: true, threadSource: null },
      ],
      projects: [
        { id: 'p1', name: 'Project one', roots: ['C:\\w\\one', 'C:\\w\\two'] },
      ],
    });
    fixture.close(); // checkpoints the WAL into the main file

    const snapshot = await createCodexDbReader().read(fixture.dbPath);
    expect(snapshot.threads).toEqual([
      {
        id: 't1',
        title: 'Title one',
        cwd: 'C:\\w\\one',
        rolloutPath: 'C:\\r\\1.jsonl',
        projectId: 'p1',
        archived: false,
        threadSource: 'subagent',
        createdAtMs: 10,
        updatedAtMs: 20,
        recencyAtMs: 30,
      },
      {
        id: 't2',
        title: null,
        cwd: null,
        rolloutPath: null,
        projectId: null,
        archived: true,
        threadSource: null,
        createdAtMs: null,
        updatedAtMs: null,
        recencyAtMs: null,
      },
    ]);
    expect(snapshot.projects).toEqual([{ id: 'p1', name: 'Project one' }]);
    expect(snapshot.projectRoots).toEqual([
      { projectId: 'p1', path: 'C:\\w\\one' },
      { projectId: 'p1', path: 'C:\\w\\two' },
    ]);
    // The columns the contract does not name (the fixture has one) never come back.
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE');
  });

  it('rejects a file that is not a database', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'state_5.sqlite');
    await fsp.writeFile(file, 'definitely not a sqlite database '.repeat(200));
    await expect(createCodexDbReader().read(file)).rejects.toThrow();
  });

  it('rejects a missing file instead of creating an empty database', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'missing.sqlite');
    await expect(createCodexDbReader().read(file)).rejects.toThrow();
    expect(await fsp.readdir(dir)).toEqual([]);
  });
});

it('uses the first message only when the Codex title is missing or blank', async () => {
  const dir = await makeTempDir();
  const message =
    'Hjälp mig med denna uppgift.\nMer information på en andra rad.';
  const fixture = await createCodexFixture(dir, {
    hostKey: FIXTURE_HOST_KEY,
    threads: [
      { id: 'unnamed', firstUserMessage: message },
      { id: 'blank', title: '   ', firstUserMessage: message },
      { id: 'named', title: 'Min titel', firstUserMessage: message },
    ],
  });
  fixture.close();
  const snapshot = await createCodexDbReader().read(fixture.dbPath);
  expect(snapshot.threads.map((thread) => thread.title)).toEqual([
    message,
    message,
    'Min titel',
  ]);
  const metadataOnly = await createCodexDbReader(false, true).read(
    fixture.dbPath,
  );
  expect(metadataOnly.threads.map((thread) => thread.title)).toEqual([
    null,
    '   ',
    'Min titel',
  ]);
  expect(metadataOnly.spawnEdges).toEqual([]);
});
