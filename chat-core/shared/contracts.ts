/** Chat source, filesystem, status and link contracts shared by Command Central and its consumers. */

// ---------------------------------------------------------------------------
// Primitive brands
// ---------------------------------------------------------------------------

/** Nominal typing so ids of different kinds cannot be mixed up by accident. */
export type Brand<T, B extends string> = T & { readonly __brand: B };

/** Globally unique chat key: `<source>:<nativeId>`, e.g. `codex:01a1...`, `claude:local_...` or `claude-cli:<session id>`. */
export type ChatKey = Brand<string, 'ChatKey'>;

/**
 * Canonical comparable path:
 * forward slashes, lower case, no trailing slash; Windows drives as `c:/...`;
 * WSL paths as `wsl/<distro>/...`. Produced only by `normalizePath` in main/sources/paths.ts.
 */
export type NormalizedPath = Brand<string, 'NormalizedPath'>;

/** A deep link that passed DeepLinkBuilder validation. Only LinkOpener accepts it. */
export type ValidatedDeepLink = Brand<string, 'ValidatedDeepLink'>;

/** Milliseconds since the Unix epoch. */
export type EpochMs = number;

/** `claude` is Claude Desktop's own list; `claude-cli` is the Claude Code sessions the host application started. */
export const CHAT_SOURCES = ['codex', 'claude', 'claude-cli'] as const;

export type ChatSourceId = (typeof CHAT_SOURCES)[number];

// ---------------------------------------------------------------------------
// Ports shared by main-process modules
// ---------------------------------------------------------------------------

export interface Clock {
  now(): EpochMs;
}

/**
 * The only filesystem surface source adapters receive. It has no write methods on purpose:
 * the "never writes to Codex/Claude stores" guarantee is enforced by the type system first
 * and by the no-write test second.
 */
export interface ReadOnlyFs {
  stat(path: string): Promise<FileStat | null>;
  readText(path: string): Promise<string>;
  /** The whole file as it is on disk; for a packed one. */
  readBytes(path: string): Promise<Buffer>;
  /** Reads at most `maxBytes` from the end of the file (UTF-8, first partial line dropped). */
  readTail(path: string, maxBytes: number): Promise<string>;
  /**
   * Reads at most `maxBytes` ending at byte `endByte` (null: end of file). The text starts at a line
   * boundary: a partial first line is dropped and `startByte` is where the returned text begins.
   */
  readChunkBefore(
    path: string,
    endByte: number | null,
    maxBytes: number,
  ): Promise<FileChunk>;
  listDir(path: string): Promise<readonly DirEntry[]>;
}

export interface FileStat {
  readonly sizeBytes: number;
  readonly mtimeMs: EpochMs;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
}

export interface FileChunk {
  readonly text: string;
  readonly startByte: number;
  /** Where the bytes read end: the requested end byte, or the file size. */
  readonly endByte: number;
}

export interface DirEntry {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
}

export interface CodexProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly roots: readonly NormalizedPath[];
}

// ---------------------------------------------------------------------------
// Chats as read from a source (before attribution and status rules)
// ---------------------------------------------------------------------------

/**
 * Turn lifecycle observed in the source's transcript tail. `limited` means the
 * account's usage limit stopped the turn and the chat waits for a retry.
 */
export type TurnState =
  'running' | 'finished' | 'aborted' | 'limited' | 'unknown';

export interface ChatSignals {
  readonly turnState: TurnState;
  /** mtime of the rollout/transcript that produced `turnState`; null when not read. */
  readonly transcriptMtimeMs: EpochMs | null;
  /** When the usage limit that stopped the turn resets; null or absent when unknown or not limited. */
  readonly limitResetsAtMs?: EpochMs | null;
  /** Explicit action request: Claude needs_action or unanswered structured Codex questions. */
  readonly needsAction: boolean;
  /** The source's own unread marker (Codex electron unread list; Claude activity after last focus). */
  readonly unread: boolean;
  /** Set when the chat's only turn record is missing or unreadable, so its state cannot be told. */
  readonly unrecorded?: boolean;
}

export interface RawChat {
  readonly key: ChatKey;
  readonly source: ChatSourceId;
  readonly nativeId: string;
  /** Claude's CLI session id, used by its message bridge rather than Desktop navigation. */
  readonly cliSessionId?: string | null;
  readonly title: string;
  readonly archived?: boolean;
  /** Normalized working directory (Claude: originCwd before cwd, so worktree sessions attribute to the origin repo). */
  readonly cwd: NormalizedPath | null;
  readonly createdAtMs: EpochMs;
  /** Last time the chat was touched (Codex max(updated_at_ms, recency_at_ms); Claude lastActivityAt). */
  readonly touchedAtMs: EpochMs;
  /** Codex only: the thread's own Codex project (threads.project_id, else legacy assignment). */
  readonly codexProjectId: string | null;
  /** Codex only: the user marked the thread as projectless in Codex. */
  readonly codexProjectless: boolean;
  readonly signals: ChatSignals;
}

export type SourceReadResult =
  | {
      readonly ok: true;
      readonly source: ChatSourceId;
      readonly readAtMs: EpochMs;
      readonly chats: readonly RawChat[];
      /** Explicit native parent/child metadata, when the adapter exposes it. */
      readonly relations?: readonly {
        readonly parent: ChatKey;
        readonly child: ChatKey;
      }[];
      /** Codex returns its projects; Claude returns []. */
      readonly codexProjects: readonly CodexProjectInfo[];
    }
  | {
      readonly ok: false;
      readonly source: ChatSourceId;
      readonly attemptedAtMs: EpochMs;
      readonly error: string;
    };

/** One adapter per desktop app. Implementations read files only through ReadOnlyFs. */
export interface ChatSource {
  readonly id: ChatSourceId;
  /** Cheap change probe (stat only). The scheduler calls read() only when this returns true. */
  hasChanged(): Promise<boolean>;
  read(): Promise<SourceReadResult>;
}

/** Isolates the SQLite library choice to one file (src/main/sources/codex/sqliteReader.ts). */
export interface CodexDbReader {
  /** Reads Codex's state database in place, read-only. */
  read(dbPath: string): Promise<CodexDbSnapshot>;
}

/** A thread's latest turn as Codex recorded it; `atMs` is when it completed, or started while still open. */
export interface RecordedTurn {
  readonly state: TurnState;
  readonly atMs: EpochMs;
  /** Structured question cards still awaiting their source-qualified replies. */
  readonly needsAction?: boolean;
}

/** Latest recorded turn of each listed thread; threads without a recorded turn are absent. */
export interface CodexTurnReader {
  latestTurns(
    threadIds: readonly string[],
  ): Promise<ReadonlyMap<string, RecordedTurn>>;
}

export interface CodexDbSnapshot {
  readonly spawnEdges?: readonly {
    readonly parent: string;
    readonly child: string;
  }[];
  readonly threads: readonly CodexThreadRow[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly projectRoots: readonly {
    readonly projectId: string;
    readonly path: string;
  }[];
}

export interface CodexThreadRow {
  readonly id: string;
  readonly title: string | null;
  readonly cwd: string | null;
  readonly rolloutPath: string | null;
  readonly projectId: string | null;
  readonly archived: boolean;
  readonly threadSource: string | null;
  readonly createdAtMs: EpochMs | null;
  readonly updatedAtMs: EpochMs | null;
  readonly recencyAtMs: EpochMs | null;
}

// ---------------------------------------------------------------------------
// Conversation pages (what the reading view shows)
// ---------------------------------------------------------------------------

/** Outcome of a tool call; null while no outcome is recorded. */
export type ToolStatus = 'running' | 'completed' | 'failed' | null;

export interface ToolCall {
  /** What was called: a tool name, or a kind such as `Kommando` or `Filändring`. */
  readonly name: string;
  /** The call's arguments or command as text, shortened. */
  readonly input: string;
  /** The recorded output, shortened; empty while none is recorded. */
  readonly output: string;
  readonly status: ToolStatus;
  /**
   * For a call that edits files: its line changes, shortened. Each line starts
   * with `+` (added), `-` (removed) or a space (unchanged); a patch's own
   * header lines are kept as they are.
   */
  readonly diff?: string;
}

/**
 * One entry of a conversation: a user or assistant message, a reasoning
 * summary, or a tool call. For a tool call `text` is a one-line title.
 */
export interface ConversationItem {
  /** The source's own id for the entry, stable across reads. */
  readonly id: string;
  readonly kind: 'user' | 'assistant' | 'reasoning' | 'tool';
  readonly text: string;
  readonly atMs: EpochMs | null;
  /** Provider provenance for order extraction; display role alone does not establish a human request. */
  readonly author?: 'human' | 'agent' | 'unknown';
  readonly tool?: ToolCall;
}

/** A tool's outcome recorded apart from its call, matched to the call by id. */
export interface ToolResult {
  readonly resultFor: string;
  readonly output: string;
  readonly failed: boolean;
}

/**
 * One read of a conversation. A page holds items oldest first; `before` reads
 * the next older page, null when there is none. `after` reads what changed
 * since this read. A change read (`delta`) holds only new or updated items;
 * when the source cannot answer one cheaply it returns the latest page with
 * `delta` false instead. `running` reports whether the chat's turn is in
 * progress; null means not read (older pages) or unchanged since `after`.
 * `results` are outcomes whose call is not among the items.
 */
export interface ConversationPage {
  readonly items: readonly ConversationItem[];
  readonly results: readonly ToolResult[];
  readonly before: string | null;
  readonly after: string | null;
  readonly running: boolean | null;
  readonly delta: boolean;
}

/** Where a read starts: the latest page, an older page, or changes since a read. */
export interface ConversationCursor {
  readonly before?: string;
  readonly after?: string;
}

export const CHAT_STATUSES = [
  'working',
  'waiting',
  'limited',
  'unread',
  'idle',
  'dusty',
  'unknown',
] as const;

export type ChatStatus = (typeof CHAT_STATUSES)[number];

export interface StatusThresholds {
  readonly dustyAfterMs: number;
  readonly storageAfterMs: number;
  /** A running turn whose transcript has not been written for longer than this counts as not running. */
  readonly workingFreshnessMs: number;
}

export const DEFAULT_THRESHOLDS: StatusThresholds = {
  dustyAfterMs: 14 * 86_400_000,
  storageAfterMs: 30 * 86_400_000,
  workingFreshnessMs: 15 * 60_000,
} as const;

// ---------------------------------------------------------------------------
// Dashboard state (what the renderer draws)
// ---------------------------------------------------------------------------

export type SourceHealthState = 'ok' | 'unreadable' | 'never-read';

export interface SourceHealth {
  readonly source: ChatSourceId;
  readonly state: SourceHealthState;
  readonly lastSuccessAtMs: EpochMs | null;
  readonly lastAttemptAtMs: EpochMs | null;
  /** Open top-level chats in the last good read; null renders as "?" (never as 0 / "nothing new"). */
  readonly chatCount: number | null;
  readonly error: string | null;
}

export type DeepLinkResult =
  | { readonly ok: true; readonly link: ValidatedDeepLink }
  | { readonly ok: false; readonly reason: string };

/** Builds and validates every outgoing link; nothing else may construct a protocol URL. */
export interface DeepLinkBuilder {
  openChat(source: ChatSourceId, nativeId: string): DeepLinkResult;
  /** `folder` must be the openFolder of a known project and an existing directory. */
  newClaudeChat(folder: string): DeepLinkResult;
}
