export type UsagePart = {
  id: string;
  depth: number;
  tokens: number;
  credits: number | null;
  usd: number | null;
  weekly: number | null;
};

export type ThreadUsage = {
  asOf: number;
  reset: number | null;
  observed: number | null;
  fallback: boolean;
  parts: UsagePart[];
};

export type Chat = {
  usage?: ThreadUsage;
  key: string;
  /** `claude-cli` is a Claude Code session Command Central started; `claude` is one from Claude Desktop's list. */
  source:
    | 'codex'
    | 'claude'
    | 'claude-cli'
    | 'gemini'
    | 'antigravity'
    | 'kimi'
    | 'grok'
    | 'grok-bot'
    | 'muse';
  nativeId: string;
  /** Claude's message-bridge target, separate from its Desktop presentation id. */
  cliSessionId?: string | null;
  title: string;
  archived?: boolean;
  project: string;
  status: string;
  /** When the usage limit that stopped the chat resets; set only for status `limited`. */
  limitResetsAtMs?: number | null;
  touchedAtMs: number;
  href: string | null;
  replyUnavailableReason?: string;
};
export type Group = {
  id: string;
  name: string;
  chatKeys: string[];
  pinned?: boolean;
};
export type FamilySort = {
  by: 'name' | 'activity' | 'manual';
  direction: 'asc' | 'desc';
};
export type FamilyChange = {
  id: string;
  chatKey: string;
  atMs: number;
  actor: 'user' | 'agent' | 'unknown';
  client: 'dashboard' | 'claude-panel' | 'mobile' | 'agent' | 'cli' | 'unknown';
  trigger: 'command' | 'drag-drop' | 'provider-create';
  action: string;
  from: { id: string; name: string } | null;
  to: { id: string; name: string } | null;
};
export type DashboardLayout = {
  familiesWidth: number;
  composerWidth: number;
  wrapTitles: boolean;
  searchMessages: boolean;
};
export type Request =
  | { action: 'snapshot' }
  | { action: 'lifecycle-progress'; requestId: string }
  | {
      action: 'manage-chats';
      requestId: string;
      operation: 'archive' | 'unarchive' | 'delete';
      targets: { key: string; title: string }[];
      confirmDelete?: boolean;
    }
  | {
      action: 'rename-chats';
      requestId: string;
      changes: import('../shared/rename').RenameChange[];
    }
  | { action: 'assigned-work-items' }
  | {
      action: 'ado-login';
      connection: { collectionUrl: string; project: string };
      username: string;
      password: string;
    }
  | { action: 'search'; query: string }
  | {
      action: 'provider-models';
      provider: 'claude' | 'codex' | 'gemini';
      folder?: string;
    }
  | { action: 'provider-skills'; provider: 'claude' | 'codex' | 'gemini' }
  | { action: 'create-tag'; name: string }
  | { action: 'set-tag-color'; name: string; color: string | null }
  | {
      action: 'tag-chats';
      chatKeys: string[];
      tags: string[];
      mode: 'add' | 'remove';
    }
  | { action: 'set-family-selection'; scope: string; chatKeys: string[] }
  | { action: 'save-group'; group: Group }
  | { action: 'delete-group'; id: string }
  | { action: 'delete-groups'; ids: string[] }
  | { action: 'pin-group'; id: string; pinned: boolean }
  | { action: 'sort-families'; sort: FamilySort }
  | { action: 'set-dashboard-layout'; layout: Partial<DashboardLayout> }
  | { action: 'reorder-families'; ids: string[] }
  | { action: 'move-chats'; groupId: string | null; chatKeys: string[] }
  | { action: 'merge-groups'; ids: string[]; targetId: string; name?: string }
  | { action: 'rename-group'; id: string; name: string }
  | {
      action: 'create-chat';
      requestId: string;
      provider:
        | 'claude'
        | 'codex'
        | 'gemini'
        | 'grok'
        | 'grok-bot'
        | 'kimi'
        | 'muse'
        | 'antigravity';
      folder: string;
      title?: string;
      prompt: string;
      familyId?: string;
      model?: string;
      effort?: string;
      /** Codex only: start the chat with Daybreak on or off. */
      daybreak?: boolean;
    }
  | { action: 'chat-settings'; chatKey: string }
  | { action: 'open'; chatKey: string }
  | { action: 'conversation'; chatKey: string; before?: string; after?: string }
  | { action: 'image'; path: string }
  | {
      action: 'send';
      requestId: string;
      chatKeys: string[];
      message: string;
      attachments?: string[];
      /** Switch the one recipient's model, reasoning level and Codex Daybreak choice from this reply on. */
      model?: string;
      effort?: string;
      daybreak?: boolean;
    };
export type Receipt = {
  requestId: string;
  /** `reason` says why nothing was sent, when the server knows; `note` what a sent message did not get. */
  results: {
    key: string;
    status: string;
    id?: string;
    reason?: string;
    note?: string;
  }[];
};
/** Ordered best first; `semantic` marks a chat found only by meaning, not by the literal words. */
export type SearchMatch = { key: string; snippet: string; semantic?: true };
export type SearchResults = {
  matches: SearchMatch[];
  total: number;
  indexed: number;
  pending: boolean;
  failed: number;
  /** Present when semantic search is configured; its progress never sets `pending`. */
  semantic?: {
    total: number;
    indexed: number;
    pending: boolean;
    failed: number;
    unavailable: boolean;
    /** Semantic hits for this query are still being computed; the literal hits are already complete. */
    querying?: true;
  };
};
export type ToolCall = {
  name: string;
  input: string;
  output: string;
  status: 'running' | 'completed' | 'failed' | null;
  /** An edit's line changes: each line starts with `+`, `-` or a space. */
  diff?: string;
};
export type ConversationItem = {
  id: string;
  kind: 'user' | 'assistant' | 'reasoning' | 'tool';
  text: string;
  atMs: number | null;
  tool?: ToolCall;
};
export type ToolResult = { resultFor: string; output: string; failed: boolean };
export type ConversationPage = {
  items: ConversationItem[];
  results: ToolResult[];
  before: string | null;
  after: string | null;
  running: boolean | null;
  delta: boolean;
};
/** A folder a new chat can start in. */
export type ProjectFolder = {
  /** What the chats there show as their project: a Codex project's name, else the folder. */
  name: string;
  folder: string;
  /** One of Codex's saved projects, the only folders Codex starts chats in. */
  codex?: true;
};
export type Snapshot = {
  readAtMs: number;
  chats: Chat[];
  providerStarts?: Chat['source'][];
  projects?: ProjectFolder[];
  groups: Group[];
  familySort?: FamilySort;
  dashboardLayout?: DashboardLayout;
  familySelections?: Record<string, string[]>;
  familyHistory?: FamilyChange[];
  tags?: string[];
  chatTags?: Record<string, string[]>;
  tagColors?: Record<string, string>;
  receipts: Receipt[];
  sources: {
    source: Chat['source'];
    ok: boolean;
    readAtMs: number | null;
  }[];
};
export type View = {
  snapshot: Snapshot | null;
  selected: string[];
  groupId: string;
  project: string;
  groupName: string;
  message: string;
  notice: string;
  busy: boolean;
  page: number;
  open: boolean;
};
declare module 'claude-code' {
  interface PluginState {
    'command-central': { view: View };
  }
}
