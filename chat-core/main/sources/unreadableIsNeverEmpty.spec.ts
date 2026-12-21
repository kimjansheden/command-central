import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';
import './__fixtures__/slowDisk';

import type { SourceReadResult } from '../../shared/contracts';
import { createClaudeSource } from './claude/claudeSource';
import { writeClaudeSession } from './__fixtures__/claudeFixture';
import {
  createCodexFixture,
  type CodexFixture,
} from './__fixtures__/codexFixture';
import {
  buildClaudeSource,
  buildCodexSource,
  FIXTURE_HOST_KEY,
} from './__fixtures__/harness';
import { failingFs } from './__fixtures__/spyFs';
import { makeTempDir, removeTempDirs } from './__fixtures__/tempDir';
import { createNodeReadOnlyFs } from './fs';

/**
 * The "?" rule: when a source cannot be read, the result is `{ ok: false, error }`,
 * never `{ ok: true, chats: [] }`, because the UI shows "?" for the first and
 * "nothing new" for the second.
 */

const fixtures: CodexFixture[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) fixture.close();
  await removeTempDirs();
});

function expectFailure(result: SourceReadResult): string {
  expect(result.ok).toBe(false);
  if (result.ok) return '';
  expect(result.error.length).toBeGreaterThan(0);
  return result.error;
}

async function healthyCodex(): Promise<CodexFixture> {
  const dir = await makeTempDir();
  const fixture = await createCodexFixture(dir, {
    hostKey: FIXTURE_HOST_KEY,
    threads: [{ id: 'a' }, { id: 'b' }],
  });
  fixtures.push(fixture);
  return fixture;
}

describe('Codex: unreadable is a failure', () => {
  it('control: the healthy fixture reads successfully', async () => {
    const fixture = await healthyCodex();
    const result = await buildCodexSource(fixture.dir).source.read();
    expect(result.ok && result.chats.length).toBe(2);
  });

  it('a missing database', async () => {
    const fixture = await healthyCodex();
    fixture.close();
    await fsp.rm(fixture.dbPath);
    await fsp.rm(`${fixture.dbPath}-wal`, { force: true });
    expectFailure(await buildCodexSource(fixture.dir).source.read());
  });

  it('a database its writer holds exclusively', async () => {
    const fixture = await healthyCodex();
    fixture.close();
    const writer = new DatabaseSync(fixture.dbPath);
    try {
      writer.exec(
        'PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE threads SET title = title;',
      );
      expect(
        expectFailure(await buildCodexSource(fixture.dir).source.read()),
      ).toMatch(/locked|busy/i);
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
    }
  });

  it('a database that is not a database', async () => {
    const fixture = await healthyCodex();
    fixture.close();
    await fsp.writeFile(fixture.dbPath, 'garbage '.repeat(500));
    await fsp.rm(`${fixture.dbPath}-wal`, { force: true });
    expectFailure(await buildCodexSource(fixture.dir).source.read());
  });

  it('a corrupt global-state file', async () => {
    const fixture = await healthyCodex();
    await fsp.writeFile(
      fixture.globalStatePath,
      '{"thread-project-assignments": {',
    );
    expectFailure(await buildCodexSource(fixture.dir).source.read());
  });

  it('a global-state file of the wrong shape', async () => {
    const fixture = await healthyCodex();
    await fsp.writeFile(
      fixture.globalStatePath,
      JSON.stringify({ 'projectless-thread-ids': 'nope' }),
    );
    expectFailure(await buildCodexSource(fixture.dir).source.read());
  });

  it('a missing global-state file', async () => {
    const fixture = await healthyCodex();
    await fsp.rm(fixture.globalStatePath);
    expectFailure(await buildCodexSource(fixture.dir).source.read());
  });
});

describe('Claude: unreadable is a failure', () => {
  const real = createNodeReadOnlyFs();

  it('an unreadable session directory', async () => {
    const base = await makeTempDir();
    const sessions = path.join(base, 'sessions');
    await writeClaudeSession(sessions, { sessionId: 'local_a' });
    const denied = failingFs(real, (p) => p.endsWith('org'));
    expectFailure(
      await buildClaudeSource(
        denied,
        sessions,
        path.join(base, 'projects'),
      ).source.read(),
    );
  });

  it('an unreadable session file', async () => {
    const base = await makeTempDir();
    const sessions = path.join(base, 'sessions');
    await writeClaudeSession(sessions, { sessionId: 'local_a' });
    const denied = failingFs(real, (p) => p.endsWith('local_a.json'));
    expectFailure(
      await buildClaudeSource(
        denied,
        sessions,
        path.join(base, 'projects'),
      ).source.read(),
    );
  });

  it('a session store that does not exist', async () => {
    const base = await makeTempDir();
    expectFailure(
      await buildClaudeSource(
        real,
        path.join(base, 'missing'),
        path.join(base, 'projects'),
      ).source.read(),
    );
  });

  it('no session store was found at all', async () => {
    const source = createClaudeSource({
      fs: real,
      clock: { now: () => Date.now() },
      sessionRoots: [],
      transcriptRoot: 'C:\\unused',
    });
    expectFailure(await source.read());
  });
});
