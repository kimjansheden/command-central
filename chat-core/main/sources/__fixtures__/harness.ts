import path from 'node:path';

import type { ChatSource, Clock, ReadOnlyFs } from '../../../shared/contracts';
import { createClaudeSource } from '../claude/claudeSource';
import { createCodexSource } from '../codex/codexSource';
import { createCodexDbReader } from '../codex/sqliteReader';
import { createCodexTurnReader } from '../codex/turnHistory';
import { createNodeReadOnlyFs } from '../fs';
import { SpyFs } from './spyFs';

export class FixedClock implements Clock {
  constructor(public nowMs: number = Date.now()) {}
  now(): number {
    return this.nowMs;
  }
}

export const FIXTURE_HOST_KEY = 'local:C:\\Users\\someone\\.codex';

export interface CodexHarness {
  readonly source: ChatSource;
  readonly spy: SpyFs;
  readonly clock: FixedClock;
}

/** Wires the real Codex adapter against a fixture directory, recording every filesystem call. */
export function buildCodexSource(
  fixtureDir: string,
  options: {
    readonly clock?: FixedClock;
    readonly wrapFs?: (fs: ReadOnlyFs) => ReadOnlyFs;
  } = {},
): CodexHarness {
  const clock = options.clock ?? new FixedClock();
  const real = createNodeReadOnlyFs();
  const spy = new SpyFs(options.wrapFs ? options.wrapFs(real) : real);
  const source = createCodexSource({
    fs: spy,
    clock,
    dbPath: path.join(fixtureDir, 'state_5.sqlite'),
    dbReader: createCodexDbReader(),
    turnReader: createCodexTurnReader(
      path.join(fixtureDir, 'thread_history_1.sqlite'),
    ),
    globalStatePath: path.join(fixtureDir, '.codex-global-state.json'),
    hostKey: FIXTURE_HOST_KEY,
  });
  return { source, spy, clock };
}

export interface ClaudeHarness {
  readonly source: ChatSource;
  readonly clock: FixedClock;
}

export function buildClaudeSource(
  fs: ReadOnlyFs,
  sessionRoot: string,
  transcriptRoot: string,
  clock: FixedClock = new FixedClock(),
): ClaudeHarness {
  const source = createClaudeSource({
    fs,
    clock,
    sessionRoots: [sessionRoot],
    transcriptRoot,
  });
  return { source, clock };
}
