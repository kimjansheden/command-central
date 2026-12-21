import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import '../__fixtures__/slowDisk';

import {
  assistantEndTurn,
  assistantToolUse,
  assistantUsageLimit,
  systemHook,
  transcriptLines,
  USAGE_LIMIT_RESETS_AT_S,
  userInterrupt,
  userToolResult,
} from '../__fixtures__/claudeFixture';
import {
  makeTempDir,
  removeTempDirs,
  writeAged,
} from '../__fixtures__/tempDir';
import { createNodeReadOnlyFs } from '../fs';
import {
  encodeProjectDir,
  readTranscriptTurnState,
  TranscriptLocator,
} from './transcriptTail';

afterEach(removeTempDirs);

const fs = createNodeReadOnlyFs();
const NOW = Date.now();
const MINUTE = 60_000;

async function transcript(content: string, ageMs: number): Promise<string> {
  const dir = await makeTempDir();
  const file = path.join(dir, 'session.jsonl');
  await writeAged(file, content, NOW, ageMs);
  return file;
}

describe('readTranscriptTurnState', () => {
  it('end_turn followed only by system entries gives finished', async () => {
    const file = await transcript(
      transcriptLines(
        assistantToolUse,
        userToolResult,
        assistantEndTurn,
        systemHook,
        systemHook,
      ),
      0,
    );
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'finished',
    );
  });

  it('tool_use then tool_result with a fresh mtime gives running', async () => {
    const file = await transcript(
      transcriptLines(assistantEndTurn, assistantToolUse, userToolResult),
      MINUTE,
    );
    const signal = await readTranscriptTurnState(fs, file, NOW);
    expect(signal.turnState).toBe('running');
    expect(signal.transcriptMtimeMs).toBeCloseTo(NOW - MINUTE, -2);
  });

  it('a trailing tool_use alone is running while fresh', async () => {
    const file = await transcript(transcriptLines(assistantToolUse), 0);
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'running',
    );
  });

  it('the same in-flight tail with a stale mtime gives unknown', async () => {
    const file = await transcript(
      transcriptLines(assistantToolUse, userToolResult),
      16 * MINUTE,
    );
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'unknown',
    );
  });

  it('a user interrupt gives aborted', async () => {
    const file = await transcript(
      transcriptLines(assistantToolUse, userInterrupt),
      0,
    );
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'aborted',
    );
  });

  it('a usage-limit stop gives limited with the recorded reset time, however old', async () => {
    const file = await transcript(
      transcriptLines(assistantToolUse, userToolResult, assistantUsageLimit),
      3 * 60 * MINUTE,
    );
    expect(await readTranscriptTurnState(fs, file, NOW)).toMatchObject({
      turnState: 'limited',
      limitResetsAtMs: USAGE_LIMIT_RESETS_AT_S * 1000,
    });
  });

  it('a retry after a usage-limit stop is no longer limited', async () => {
    const file = await transcript(
      transcriptLines(assistantUsageLimit, userToolResult, assistantToolUse),
      0,
    );
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'running',
    );
  });

  it('other stop reasons than tool_use end the turn too', async () => {
    const maxTokens = {
      type: 'assistant',
      message: { stop_reason: 'max_tokens' },
    };
    const file = await transcript(transcriptLines(maxTokens), 0);
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'finished',
    );
  });

  it('skips entry types it does not understand and survives junk lines', async () => {
    const file = await transcript(
      `${transcriptLines(assistantEndTurn)}garbage\n${transcriptLines({ type: 'file-history-snapshot' }, systemHook)}`,
      0,
    );
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'finished',
    );
  });

  it('no assistant or user entry at all is unknown', async () => {
    const file = await transcript(transcriptLines(systemHook), 0);
    expect((await readTranscriptTurnState(fs, file, NOW)).turnState).toBe(
      'unknown',
    );
  });

  it('a missing transcript is unknown with no mtime', async () => {
    const dir = await makeTempDir();
    expect(
      await readTranscriptTurnState(fs, path.join(dir, 'x.jsonl'), NOW),
    ).toEqual({
      turnState: 'unknown',
      transcriptMtimeMs: null,
      lastEntryAtMs: null,
    });
  });
});

describe('TranscriptLocator', () => {
  async function root(): Promise<string> {
    return makeTempDir();
  }

  it('encodes every non-alphanumeric character as a dash', () => {
    expect(encodeProjectDir('C:\\Workspace\\my app.v2')).toBe(
      'C--Workspace-my-app-v2',
    );
  });

  it('finds the transcript by the encoded originCwd before cwd', async () => {
    const dir = await root();
    await writeAged(
      path.join(dir, encodeProjectDir('C:\\work\\origin'), 'cli1.jsonl'),
      '{}',
      NOW,
      0,
    );
    await writeAged(
      path.join(dir, encodeProjectDir('C:\\work\\wt'), 'cli1.jsonl'),
      '{}',
      NOW,
      0,
    );
    const found = await new TranscriptLocator(fs, dir).locate('cli1', [
      'C:\\work\\origin',
      'C:\\work\\wt',
    ]);
    expect(found).toBe(
      path.join(dir, encodeProjectDir('C:\\work\\origin'), 'cli1.jsonl'),
    );
  });

  it('falls back to cwd, then to scanning the project directories', async () => {
    const dir = await root();
    await writeAged(
      path.join(dir, encodeProjectDir('C:\\work\\wt'), 'cli2.jsonl'),
      '{}',
      NOW,
      0,
    );
    await writeAged(
      path.join(dir, 'some-other-encoding', 'cli3.jsonl'),
      '{}',
      NOW,
      0,
    );
    const locator = new TranscriptLocator(fs, dir);
    expect(
      await locator.locate('cli2', ['C:\\work\\origin', 'C:\\work\\wt']),
    ).toBe(path.join(dir, encodeProjectDir('C:\\work\\wt'), 'cli2.jsonl'));
    expect(await locator.locate('cli3', ['C:\\nowhere'])).toBe(
      path.join(dir, 'some-other-encoding', 'cli3.jsonl'),
    );
    expect(await locator.locate('cli4', ['C:\\nowhere'])).toBeNull();
  });

  it('refuses ids that could escape the root', async () => {
    const dir = await root();
    await fsp.writeFile(path.join(dir, 'secret.jsonl'), '{}');
    const locator = new TranscriptLocator(fs, dir);
    expect(await locator.locate('..\\secret', [null])).toBeNull();
    expect(await locator.locate('../secret', [null])).toBeNull();
    expect(await locator.locate(null, ['C:\\x'])).toBeNull();
  });
});
