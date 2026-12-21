import path from 'node:path';

import {
  CHAT_SOURCES,
  DEFAULT_THRESHOLDS,
  type ChatKey,
  type ChatSource,
  type ChatSourceId,
  type Clock,
  type RawChat,
  type ReadOnlyFs,
  type SourceReadResult,
  type StatusThresholds,
} from '../../../shared/contracts';
import type { SourceLogger } from '../fs';
import {
  DEFAULT_PATH_OPTIONS,
  normalizePath,
  type PathOptions,
} from '../paths';
import {
  parseClaudeSessionFile,
  type ClaudeSessionRecord,
} from './sessionFile';
import {
  readTranscriptTurnState,
  TranscriptLocator,
  type TranscriptSignal,
} from './transcriptTail';

/**
 * ChatSource for Claude Desktop: one JSON file per session under
 * `claude-code-sessions/<account>/<org>/`. A chat is open when its file does
 * not say `isArchived: true`.
 */

const SOURCE_ID: ChatSourceId = CHAT_SOURCES[1];
// Tails are read only for sessions touched recently; older ones are not running.
const TAIL_WINDOW_MS = 30 * 60_000;
// An older session can still be stopped by a usage limit; weekly limits reset within this window.
const LIMIT_WINDOW_MS = 7 * 86_400_000;
const SETTLED: TranscriptSignal = {
  turnState: 'finished',
  transcriptMtimeMs: null,
  lastEntryAtMs: null,
};
// The app records a turn's end within seconds of its last entry; an entry this much later was made outside the app.
const OUTSIDE_TURN_MS = 60_000;
// Activity this long after the last focus counts as unseen (clock/IO jitter).
const UNREAD_GRACE_MS = 5_000;
const SESSION_FILE = /^local_.+\.json$/;

export interface ClaudeSourceDeps {
  readonly fs: ReadOnlyFs;
  readonly clock: Clock;
  /** Configured `claude-code-sessions` directories. */
  readonly sessionRoots: readonly string[];
  readonly transcriptRoot: string;
  readonly includeArchived?: boolean;
  readonly pathOptions?: PathOptions;
  readonly thresholds?: StatusThresholds;
  readonly log?: SourceLogger;
}

interface SessionFileInfo {
  readonly path: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function signatureOf(files: readonly SessionFileInfo[]): string {
  return files
    .map((file) => `${file.path}|${file.sizeBytes}|${file.mtimeMs}`)
    .join('\n');
}

export function createClaudeSource(deps: ClaudeSourceDeps): ClaudeSource {
  return new ClaudeSource(deps);
}

/** Caches parsed session records by path and stat signature until a later listing removes them. */
class ClaudeSource implements ChatSource {
  private readonly fs;
  private readonly clock;
  private readonly sessionRoots;
  private readonly transcriptRoot;
  private readonly pathOptions;
  private readonly thresholds;
  private readonly log;
  private readonly parsedCache;
  // Settled sessions change only with new activity, so each tail is read once per activity time.
  private readonly settledCache = new Map<
    string,
    { readonly version: string; readonly signal: TranscriptSignal }
  >();
  private lastSignature: string | null;
  constructor(private readonly deps: ClaudeSourceDeps) {
    this.fs = this.deps.fs;
    this.clock = this.deps.clock;
    this.sessionRoots = this.deps.sessionRoots;
    this.transcriptRoot = this.deps.transcriptRoot;
    this.pathOptions = this.deps.pathOptions ?? DEFAULT_PATH_OPTIONS;
    this.thresholds = this.deps.thresholds ?? DEFAULT_THRESHOLDS;
    this.log = this.deps.log ?? (() => undefined);
    this.parsedCache = new Map<
      string,
      {
        readonly signature: string;
        readonly record: ClaudeSessionRecord;
      }
    >();
    this.lastSignature = null;
  }
  /** Lists `<root>/<account>/<org>/local_*.json` (one level each) with their stats. */
  private async listSessionFiles(): Promise<SessionFileInfo[]> {
    if (this.sessionRoots.length === 0) {
      throw new Error('Claude session store not found');
    }
    const files: SessionFileInfo[] = [];
    for (const root of this.sessionRoots) {
      for (const account of (await this.fs.listDir(root)).filter(
        (entry) => entry.isDirectory,
      )) {
        const accountDir = path.win32.join(root, account.name);
        for (const org of (await this.fs.listDir(accountDir)).filter(
          (entry) => entry.isDirectory,
        )) {
          const orgDir = path.win32.join(accountDir, org.name);
          for (const entry of (await this.fs.listDir(orgDir)).filter(
            (entry) => entry.isFile && SESSION_FILE.test(entry.name),
          )) {
            const filePath = path.win32.join(orgDir, entry.name);
            const stat = await this.fs.stat(filePath);
            // Gone between listing and stat: the session was deleted, which is real absence.
            if (stat !== null) {
              files.push({
                path: filePath,
                sizeBytes: stat.sizeBytes,
                mtimeMs: stat.mtimeMs,
              });
            }
          }
        }
      }
    }
    return files;
  }

  private async loadRecords(
    files: readonly SessionFileInfo[],
  ): Promise<ClaudeSessionRecord[]> {
    const records: ClaudeSessionRecord[] = [];
    const failures: string[] = [];
    const seen = new Set<string>();
    for (const file of files) {
      seen.add(file.path);
      const signature = `${file.sizeBytes}|${file.mtimeMs}`;
      const cached = this.parsedCache.get(file.path);
      if (cached?.signature === signature) {
        records.push(cached.record);
        continue;
      }
      try {
        const record = parseClaudeSessionFile(
          await this.fs.readText(file.path),
        );
        this.parsedCache.set(file.path, { signature, record });
        records.push(record);
      } catch (error) {
        failures.push(`${path.win32.basename(file.path)}: ${describe(error)}`);
      }
    }
    for (const cachedPath of this.parsedCache.keys()) {
      if (!seen.has(cachedPath)) this.parsedCache.delete(cachedPath);
    }
    if (failures.length > 0) {
      // A session we could not read is unknown, not absent: fail the whole read.
      throw new Error(
        `${failures.length} Claude session file(s) unreadable; first: ${failures[0] ?? ''}`,
      );
    }
    return records;
  }

  /**
   * When the transcript was last written, if it is in its own project folder.
   * A turn started outside the app, such as one the message bridge starts in
   * a sleeping chat, is recorded there while the session file stays as it was.
   */
  private async transcriptWrittenAt(
    record: ClaudeSessionRecord,
    locator: TranscriptLocator,
  ): Promise<number | null> {
    const transcript = await locator.locate(
      record.cliSessionId,
      [record.originCwd, record.cwd],
      false,
    );
    return transcript === null
      ? null
      : ((await this.fs.stat(transcript))?.mtimeMs ?? null);
  }

  private async turnSignalFor(
    record: ClaudeSessionRecord,
    recordedAtMs: number,
    nowMs: number,
    locator: TranscriptLocator,
  ): Promise<TranscriptSignal> {
    if (nowMs - recordedAtMs <= TAIL_WINDOW_MS) {
      return this.readTail(record, nowMs, locator);
    }
    const writtenAtMs = await this.transcriptWrittenAt(record, locator);
    const activeAtMs = Math.max(recordedAtMs, writtenAtMs ?? 0);
    if (nowMs - activeAtMs <= TAIL_WINDOW_MS) {
      return this.readTail(record, nowMs, locator);
    }
    // Not touched recently: not running. A usage-limit stop and a turn made outside the app are still worth showing.
    if (nowMs - activeAtMs > LIMIT_WINDOW_MS) return SETTLED;
    const version = `${recordedAtMs}|${writtenAtMs ?? ''}`;
    const cached = this.settledCache.get(record.sessionId);
    if (cached?.version === version) return cached.signal;
    const read = await this.readTail(record, nowMs, locator);
    const signal =
      read.turnState === 'limited'
        ? read
        : { ...SETTLED, lastEntryAtMs: read.lastEntryAtMs };
    this.settledCache.set(record.sessionId, { version, signal });
    return signal;
  }

  private async readTail(
    record: ClaudeSessionRecord,
    nowMs: number,
    locator: TranscriptLocator,
  ): Promise<TranscriptSignal> {
    const transcript = await locator.locate(record.cliSessionId, [
      record.originCwd,
      record.cwd,
    ]);
    if (transcript === null) {
      return {
        turnState: 'unknown',
        transcriptMtimeMs: null,
        lastEntryAtMs: null,
      };
    }
    return readTranscriptTurnState(
      this.fs,
      transcript,
      nowMs,
      this.thresholds.workingFreshnessMs,
    );
  }

  private async toRawChat(
    record: ClaudeSessionRecord,
    nowMs: number,
    locator: TranscriptLocator,
    tailErrors: string[],
  ): Promise<RawChat> {
    const recordedAtMs = record.lastActivityAtMs ?? record.createdAtMs ?? 0;
    let signal: TranscriptSignal;
    try {
      signal = await this.turnSignalFor(record, recordedAtMs, nowMs, locator);
    } catch (error) {
      tailErrors.push(describe(error));
      signal = {
        turnState: 'unknown',
        transcriptMtimeMs: null,
        lastEntryAtMs: null,
      };
    }
    // The transcript holds a later turn than the app recorded: that turn is the
    // chat's latest activity, and the app's summary describes the turn before it.
    const outsideTurn =
      (signal.lastEntryAtMs ?? 0) > recordedAtMs + OUTSIDE_TURN_MS;
    const touchedAtMs = outsideTurn ? signal.lastEntryAtMs! : recordedAtMs;
    const unseenActivity =
      (record.lastActivityAtMs !== null || outsideTurn) &&
      touchedAtMs > (record.lastFocusedAtMs ?? 0) + UNREAD_GRACE_MS;
    return {
      key: `${SOURCE_ID}:${record.sessionId}` as ChatKey,
      source: SOURCE_ID,
      nativeId: record.sessionId,
      cliSessionId: record.cliSessionId,
      title: record.title,
      ...(record.isArchived ? { archived: true } : {}),
      // originCwd first so a worktree session attributes to its origin repo.
      cwd: normalizePath(
        record.originCwd || record.cwd || '',
        this.pathOptions,
      ),
      createdAtMs: record.createdAtMs ?? touchedAtMs,
      touchedAtMs,
      codexProjectId: null,
      codexProjectless: false,
      signals: {
        turnState: signal.turnState,
        transcriptMtimeMs: signal.transcriptMtimeMs,
        limitResetsAtMs: signal.limitResetsAtMs ?? null,
        // A summary category describes the result, not whether the user must act.
        needsAction:
          record.hasNeedsAction &&
          !outsideTurn &&
          signal.turnState !== 'running',
        unread: unseenActivity && signal.turnState !== 'running',
      },
    };
  }

  id = SOURCE_ID;

  /**
   * Returns the unique file parsed for this id, or null for unknown/ambiguous
   * ids. Main passes this path to the archive script; it never crosses IPC.
   * The parsed cache is pruned on each successful session-file listing.
   */
  sessionFileOf(nativeId: string): string | null {
    const files = [...this.parsedCache].filter(
      ([, cached]) => cached.record.sessionId === nativeId,
    );
    return files.length === 1 ? (files[0]?.[0] ?? null) : null;
  }

  async hasChanged(): Promise<boolean> {
    try {
      return signatureOf(await this.listSessionFiles()) !== this.lastSignature;
    } catch {
      // Unreadable counts as changed so read() reports the failure.
      return true;
    }
  }

  async read(): Promise<SourceReadResult> {
    const attemptedAtMs = this.clock.now();
    try {
      const files = await this.listSessionFiles();
      const records = await this.loadRecords(files);
      const locator = new TranscriptLocator(this.fs, this.transcriptRoot);
      const tailErrors: string[] = [];
      const chats: RawChat[] = [];
      const current = new Set(records.map((record) => record.sessionId));
      for (const id of this.settledCache.keys()) {
        if (!current.has(id)) this.settledCache.delete(id);
      }
      for (const record of records) {
        if (record.isArchived && !this.deps.includeArchived) continue;
        chats.push(
          await this.toRawChat(record, attemptedAtMs, locator, tailErrors),
        );
      }
      if (tailErrors.length > 0) {
        this.log(
          `claude: ${tailErrors.length} transcript(s) unreadable; first: ${tailErrors[0] ?? ''}`,
        );
      }
      this.lastSignature = signatureOf(files);
      return {
        ok: true,
        source: SOURCE_ID,
        readAtMs: attemptedAtMs,
        chats,
        relations: records.flatMap((record) =>
          record.parentSessionId
            ? [
                {
                  parent: `${SOURCE_ID}:${record.parentSessionId}` as ChatKey,
                  child: `${SOURCE_ID}:${record.sessionId}` as ChatKey,
                },
              ]
            : [],
        ),
        codexProjects: [],
      };
    } catch (error) {
      return {
        ok: false,
        source: SOURCE_ID,
        attemptedAtMs,
        error: `Claude sessions unreadable: ${describe(error)}`,
      };
    }
  }
}
