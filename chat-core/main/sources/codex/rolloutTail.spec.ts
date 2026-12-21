import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import '../__fixtures__/slowDisk';

import type { NormalizedPath } from '../../../shared/contracts';
import { rolloutLines } from '../__fixtures__/codexFixture';
import { failingFs } from '../__fixtures__/spyFs';
import {
  makeTempDir,
  removeTempDirs,
  writeAged,
} from '../__fixtures__/tempDir';
import { createNodeReadOnlyFs } from '../fs';
import { normalizePath } from '../paths';
import { readRolloutTurnState } from './rolloutTail';

afterEach(removeTempDirs);

const fs = createNodeReadOnlyFs();
const NOW = Date.now();
const MINUTE = 60_000;

async function rollout(
  content: string,
  ageMs: number,
): Promise<NormalizedPath> {
  const dir = await makeTempDir();
  const file = path.join(dir, 'rollout.jsonl');
  await writeAged(file, content, NOW, ageMs);
  const normalized = normalizePath(file);
  if (normalized === null) throw new Error('fixture path did not normalize');
  return normalized;
}

describe('readRolloutTurnState', () => {
  it('task_complete gives finished', async () => {
    const file = await rollout(
      rolloutLines('task_started', 'task_complete'),
      0,
    );
    expect(await readRolloutTurnState(fs, file, NOW)).toMatchObject({
      turnState: 'finished',
    });
  });

  it('task_started with a fresh mtime gives running', async () => {
    const file = await rollout(
      rolloutLines('task_complete', 'task_started'),
      MINUTE,
    );
    const signal = await readRolloutTurnState(fs, file, NOW);
    expect(signal.turnState).toBe('running');
    expect(signal.transcriptMtimeMs).toBeCloseTo(NOW - MINUTE, -2);
  });

  it('task_started with a 16 minute old mtime falls out through the freshness cap', async () => {
    const file = await rollout(rolloutLines('task_started'), 16 * MINUTE);
    expect((await readRolloutTurnState(fs, file, NOW)).turnState).toBe(
      'unknown',
    );
  });

  it('a 15 minute old running turn is still believed (boundary)', async () => {
    const file = await rollout(
      rolloutLines('task_started'),
      15 * MINUTE - 1000,
    );
    expect((await readRolloutTurnState(fs, file, NOW)).turnState).toBe(
      'running',
    );
  });

  it('turn_aborted gives aborted regardless of age', async () => {
    const file = await rollout(
      rolloutLines('task_started', 'turn_aborted'),
      3 * 60 * MINUTE,
    );
    expect((await readRolloutTurnState(fs, file, NOW)).turnState).toBe(
      'aborted',
    );
  });

  it('no lifecycle event and fresh gives running; stale gives unknown', async () => {
    const content = rolloutLines(null, 'item_completed', 'token_count');
    expect(
      (await readRolloutTurnState(fs, await rollout(content, 0), NOW))
        .turnState,
    ).toBe('running');
    expect(
      (await readRolloutTurnState(fs, await rollout(content, 60 * MINUTE), NOW))
        .turnState,
    ).toBe('unknown');
  });

  it('the last lifecycle event wins', async () => {
    const reopened = await rollout(
      rolloutLines('task_complete', 'task_started'),
      0,
    );
    expect((await readRolloutTurnState(fs, reopened, NOW)).turnState).toBe(
      'running',
    );
    const closed = await rollout(
      rolloutLines('task_started', 'task_complete', 'item_completed'),
      0,
    );
    expect((await readRolloutTurnState(fs, closed, NOW)).turnState).toBe(
      'finished',
    );
  });

  it('widens from 256 KB to 1 MB when the lifecycle event is further back', async () => {
    const filler = JSON.stringify({
      type: 'event_msg',
      payload: { type: 'item_completed', pad: 'x'.repeat(900) },
    });
    const lines = Array.from({ length: 450 }, () => filler).join('\n'); // about 400 KB
    const content = `${rolloutLines('task_complete')}${lines}\n`;
    expect(content.length).toBeGreaterThan(300 * 1024);
    const file = await rollout(content, 0);
    expect((await readRolloutTurnState(fs, file, NOW)).turnState).toBe(
      'finished',
    );
  });

  it('ignores junk lines and a cut first line', async () => {
    const content = `{"type":"event_msg","payload":{"type":"task_complete"}}\nnot json\n${rolloutLines('task_started')}{"half":`;
    const file = await rollout(content, 0);
    expect((await readRolloutTurnState(fs, file, NOW)).turnState).toBe(
      'running',
    );
  });

  it('a missing rollout is unknown with no mtime', async () => {
    const dir = await makeTempDir();
    const missing = normalizePath(
      path.join(dir, 'gone.jsonl'),
    ) as NormalizedPath;
    expect(await readRolloutTurnState(fs, missing, NOW)).toEqual({
      turnState: 'unknown',
      transcriptMtimeMs: null,
    });
  });

  it('a directory where the rollout should be is unknown (nothing to read)', async () => {
    const dir = await makeTempDir();
    await fsp.mkdir(path.join(dir, 'rollout.jsonl'));
    const asDir = normalizePath(
      path.join(dir, 'rollout.jsonl'),
    ) as NormalizedPath;
    expect((await readRolloutTurnState(fs, asDir, NOW)).turnState).toBe(
      'unknown',
    );
  });

  it('a rollout that exists but cannot be read is an error, never a clean state', async () => {
    const file = await rollout(rolloutLines('task_complete'), 0);
    const denied = failingFs(fs, (p) => p.endsWith('rollout.jsonl'));
    await expect(readRolloutTurnState(denied, file, NOW)).rejects.toThrow(
      /EACCES/,
    );
  });
});
