import {
  CHAT_SOURCES,
  DEFAULT_THRESHOLDS,
  type ChatKey,
  type ChatSource,
  type ChatSourceId,
  type Clock,
  type CodexDbReader,
  type CodexDbSnapshot,
  type CodexProjectInfo,
  type CodexThreadRow,
  type CodexTurnReader,
  type RecordedTurn,
  type NormalizedPath,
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
import { parseCodexGlobalState, type CodexGlobalState } from './globalState';
import { readRolloutTurnState, type TurnSignal } from './rolloutTail';
import { historyIsCurrent } from './turnHistory';

/**
 * ChatSource for Codex Desktop. Top-level threads are `archived = 0` with a
 * `thread_source` that is not a sub-agent or guardian review.
 */

const SOURCE_ID: ChatSourceId = CHAT_SOURCES[0];
const NON_TOP_LEVEL_SOURCES = new Set(['subagent', 'guardian_review']);
// Rollout tails are read only for threads touched recently; older ones are finished.
const TAIL_WINDOW_MS = 30 * 60_000;

export interface CodexSourceDeps {
  readonly fs: ReadOnlyFs;
  readonly clock: Clock;
  /** Codex's `state_5.sqlite`, read in place; its `-wal` sibling is part of the change probe. */
  readonly dbPath: string;
  readonly dbReader: CodexDbReader;
  /** Latest turn per thread for paginated history; without it only rollout tails are read. */
  readonly turnReader?: CodexTurnReader;
  readonly globalStatePath: string;
  /** `local:<codexHome>`: this machine's key in the global state's per-host maps. */
  readonly hostKey: string;
  readonly includeArchived?: boolean;
  readonly pathOptions?: PathOptions;
  readonly thresholds?: StatusThresholds;
  readonly log?: SourceLogger;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isTopLevel(thread: CodexThreadRow, includeArchived = false): boolean {
  return (
    (includeArchived || !thread.archived) &&
    !NON_TOP_LEVEL_SOURCES.has(thread.threadSource ?? 'user')
  );
}

function touchedAt(thread: CodexThreadRow): number {
  return Math.max(thread.updatedAtMs ?? 0, thread.recencyAtMs ?? 0);
}

export function createCodexSource(deps: CodexSourceDeps): ChatSource {
  return new CodexSource(deps);
}

/** Retains the last successful global-state signature and shares an in-flight read between callers. */
class CodexSource implements ChatSource {
  private readonly fs;
  private readonly clock;
  private readonly dbReader;
  private readonly pathOptions;
  private readonly thresholds;
  private readonly log;
  private lastGlobalStateSignature: string | null;
  private lastDbSignature: string | null;
  private inFlight: Promise<SourceReadResult> | null;
  constructor(private readonly deps: CodexSourceDeps) {
    this.fs = this.deps.fs;
    this.clock = this.deps.clock;
    this.dbReader = this.deps.dbReader;
    this.pathOptions = this.deps.pathOptions ?? DEFAULT_PATH_OPTIONS;
    this.thresholds = this.deps.thresholds ?? DEFAULT_THRESHOLDS;
    this.log = this.deps.log ?? (() => undefined);
    this.lastGlobalStateSignature = null;
    this.lastDbSignature = null;
    this.inFlight = null;
  }
  /** Size and mtime of the database and its WAL; the read marks in `-shm` change on every read. */
  private async dbSignature(): Promise<string | null> {
    const db = await this.fs.stat(this.deps.dbPath);
    if (db === null) return null;
    const wal = await this.fs.stat(`${this.deps.dbPath}-wal`);
    const walPart = wal === null ? '-' : `${wal.sizeBytes}:${wal.mtimeMs}`;
    return `${db.sizeBytes}:${db.mtimeMs}|${walPart}`;
  }

  private async globalStateSignature(): Promise<string | null> {
    const stat = await this.fs.stat(this.deps.globalStatePath);
    return stat === null ? null : `${stat.sizeBytes}|${stat.mtimeMs}`;
  }

  /** Reads all listed threads: an unanswered question can outlive the activity window. */
  private async recordedTurns(
    threads: readonly CodexThreadRow[],
  ): Promise<ReadonlyMap<string, RecordedTurn>> {
    if (this.deps.turnReader === undefined) return new Map();
    try {
      return await this.deps.turnReader.latestTurns(
        threads.map((thread) => thread.id),
      );
    } catch (error) {
      this.log(`codex: turn history unreadable: ${describe(error)}`);
      return new Map();
    }
  }

  private async turnSignalFor(
    thread: CodexThreadRow,
    touchedAtMs: number,
    nowMs: number,
    tailErrors: string[],
    recorded: RecordedTurn | undefined,
  ): Promise<TurnSignal> {
    // Not touched recently: finished by default, no rollout read.
    if (nowMs - touchedAtMs > TAIL_WINDOW_MS) {
      return { turnState: 'finished', transcriptMtimeMs: null };
    }
    const rollout = await this.rolloutSignal(thread, nowMs, tailErrors);
    // A running turn is believed only while the thread itself keeps being updated.
    if (
      recorded !== undefined &&
      historyIsCurrent(recorded, rollout.transcriptMtimeMs)
    ) {
      const fresh = nowMs - touchedAtMs <= this.thresholds.workingFreshnessMs;
      return {
        turnState:
          recorded.state === 'running' && !fresh ? 'unknown' : recorded.state,
        transcriptMtimeMs: touchedAtMs,
      };
    }
    return rollout;
  }

  private async rolloutSignal(
    thread: CodexThreadRow,
    nowMs: number,
    tailErrors: string[],
  ): Promise<TurnSignal> {
    const rolloutPath =
      thread.rolloutPath === null
        ? null
        : normalizePath(thread.rolloutPath, this.pathOptions);
    if (rolloutPath === null) {
      return { turnState: 'unknown', transcriptMtimeMs: null };
    }
    try {
      return await readRolloutTurnState(
        this.fs,
        rolloutPath,
        nowMs,
        this.thresholds.workingFreshnessMs,
      );
    } catch (error) {
      tailErrors.push(describe(error));
      return { turnState: 'unknown', transcriptMtimeMs: null };
    }
  }

  private async toRawChat(
    thread: CodexThreadRow,
    state: CodexGlobalState,
    nowMs: number,
    tailErrors: string[],
    recorded: RecordedTurn | undefined,
  ): Promise<RawChat> {
    const touchedAtMs = touchedAt(thread);
    const signal = await this.turnSignalFor(
      thread,
      touchedAtMs,
      nowMs,
      tailErrors,
      recorded,
    );
    return {
      key: `${SOURCE_ID}:${thread.id}` as ChatKey,
      source: SOURCE_ID,
      nativeId: thread.id,
      title: thread.title ?? '',
      ...(thread.archived ? { archived: true } : {}),
      cwd:
        thread.cwd === null
          ? null
          : normalizePath(thread.cwd, this.pathOptions),
      createdAtMs: thread.createdAtMs ?? touchedAtMs,
      touchedAtMs,
      // The thread's own project first, else the user's assignment in global state.
      codexProjectId: thread.projectId ?? state.assignedProjectId(thread.id),
      codexProjectless: state.isProjectless(thread.id),
      signals: {
        turnState: signal.turnState,
        transcriptMtimeMs: signal.transcriptMtimeMs,
        needsAction: recorded?.needsAction ?? false,
        unread: state.isUnread(thread.id),
      },
    };
  }

  private toProjects(snapshot: CodexDbSnapshot): CodexProjectInfo[] {
    return snapshot.projects.map((project) => ({
      id: project.id,
      name: project.name,
      roots: snapshot.projectRoots
        .filter((root) => root.projectId === project.id)
        .map((root) => normalizePath(root.path, this.pathOptions))
        .filter((root): root is NormalizedPath => root !== null),
    }));
  }

  private async doRead(): Promise<SourceReadResult> {
    const attemptedAtMs = this.clock.now();
    try {
      const dbSignature = await this.dbSignature();
      if (dbSignature === null)
        throw new Error('Codex state database not found');
      const db = await this.dbReader.read(this.deps.dbPath);
      const signature = await this.globalStateSignature();
      if (signature === null) throw new Error('Codex global state not found');
      const state = parseCodexGlobalState(
        await this.fs.readText(this.deps.globalStatePath),
        this.deps.hostKey,
      );
      const tailErrors: string[] = [];
      const chats: RawChat[] = [];
      const threads = db.threads.filter((thread) =>
        isTopLevel(thread, this.deps.includeArchived),
      );
      const recorded = await this.recordedTurns(threads);
      for (const thread of threads) {
        chats.push(
          await this.toRawChat(
            thread,
            state,
            attemptedAtMs,
            tailErrors,
            recorded.get(thread.id),
          ),
        );
      }
      if (tailErrors.length > 0)
        this.log(
          `codex: ${tailErrors.length} rollout(s) unreadable; first: ${tailErrors[0] ?? ''}`,
        );
      this.lastGlobalStateSignature = signature;
      this.lastDbSignature = dbSignature;
      return {
        ok: true,
        source: SOURCE_ID,
        readAtMs: attemptedAtMs,
        chats,
        ...(db.spawnEdges
          ? {
              relations: db.spawnEdges.map((edge) => ({
                parent: `${SOURCE_ID}:${edge.parent}` as ChatKey,
                child: `${SOURCE_ID}:${edge.child}` as ChatKey,
              })),
            }
          : {}),
        codexProjects: this.toProjects(db),
      };
    } catch (error) {
      return {
        ok: false,
        source: SOURCE_ID,
        attemptedAtMs,
        error: `Codex unreadable: ${describe(error)}`,
      };
    }
  }

  id = SOURCE_ID;

  async hasChanged(): Promise<boolean> {
    try {
      return (
        (await this.dbSignature()) !== this.lastDbSignature ||
        (await this.globalStateSignature()) !== this.lastGlobalStateSignature
      );
    } catch {
      // Unreadable counts as changed so read() reports the failure.
      return true;
    }
  }

  read(): Promise<SourceReadResult> {
    // One read at a time: a second caller shares the first one's result.
    this.inFlight ??= this.doRead().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }
}
