import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';

import {
  DEFAULT_THRESHOLDS,
  type ConversationCursor,
  type ConversationItem,
  type ConversationPage,
  type ReadOnlyFs,
  type ToolResult,
  type ToolStatus,
} from '../../../shared/contracts';
import {
  asText,
  isRecord,
  messageText,
  operatorMessages,
  PAGE_ITEMS,
  parseCursor,
  readJsonlDelta,
  readJsonlPage,
  reasoningText,
  resultText,
  timestampMs,
  toolItem,
  toolTitle,
  userText,
} from '../conversation';
import { memoryChunks, parseJsonLines } from '../fs';
import { DEFAULT_PATH_OPTIONS, normalizePath, toWindowsPath } from '../paths';
import { lastLifecycleState, readRolloutTurnState } from './rolloutTail';
import { historyIsCurrent, latestTurn } from './turnHistory';
import { messageAuthor } from '../messageAuthor';

/**
 * Pages the conversation of one Codex chat. Threads with paginated history
 * keep their items in `thread_history_1.sqlite`; each page is one indexed
 * range read on (thread_id, rollout_ordinal). Threads without history rows
 * have only their rollout file, which is read from its end, or unpacked first
 * when Codex has packed it. Both databases are Codex's live stores and are
 * opened read-only.
 */

const HISTORY_PAGE_SQL =
  'SELECT item_id, rollout_ordinal, created_at_ms, item_type, item_json ' +
  'FROM thread_items WHERE thread_id = ? AND rollout_ordinal < ? ' +
  'ORDER BY rollout_ordinal DESC LIMIT ?';
const HAS_HISTORY_SQL =
  'SELECT 1 FROM thread_items WHERE thread_id = ? LIMIT 1';
// Items added or updated after a change cursor, on the (thread_id, updated_at_ordinal) index.
const HISTORY_CHANGES_SQL =
  'SELECT item_id, rollout_ordinal, updated_at_ordinal, created_at_ms, item_type, item_json ' +
  'FROM thread_items WHERE thread_id = ? AND updated_at_ordinal > ? ' +
  'ORDER BY updated_at_ordinal LIMIT ?';
const LAST_UPDATE_SQL =
  'SELECT max(updated_at_ordinal) AS updated FROM thread_items WHERE thread_id = ?';
const NEWEST_ITEM_SQL =
  'SELECT created_at_ms FROM thread_items WHERE thread_id = ? ' +
  'ORDER BY rollout_ordinal DESC LIMIT 1';
const ROLLOUT_PATH_SQL = 'SELECT rollout_path FROM threads WHERE id = ?';

const OPENING_PROMPT =
  /^<codex_delegation>\r?\n[ \t]*<source_thread_id>[0-9a-f-]{36}<\/source_thread_id>\r?\n[ \t]*<input>Requested by: Command Central operator\r?\n\r?\n([^<]*)<\/input>\r?\n<\/codex_delegation>$/u;
const XML_TEXT_ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
};

const STATUSES: Readonly<Record<string, ToolStatus>> = {
  inProgress: 'running',
  completed: 'completed',
  failed: 'failed',
  declined: 'failed',
};

function texts(content: unknown, type: string): string[] {
  if (!Array.isArray(content)) return [];
  return (content as unknown[]).flatMap((block) =>
    isRecord(block) &&
    block['type'] === type &&
    typeof block['text'] === 'string'
      ? [block['text']]
      : [],
  );
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === 'string')
    : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Desktop records opening prompts and replies to idle threads as incoming app tool results. */
function appDelegation(item: Record<string, unknown>): string {
  const output = item['output'];
  if (
    item['namespace'] !== 'codex_app' ||
    item['name'] !== 'send_message_to_thread' ||
    typeof output !== 'string' ||
    !output.startsWith('<codex_delegation>')
  )
    return '';
  return output;
}

function appOperatorPrompt(item: Record<string, unknown>): string {
  const output = appDelegation(item);
  const opening = OPENING_PROMPT.exec(output)?.[1];
  if (opening !== undefined)
    return opening.replace(
      /&(?:amp|lt|gt);/gu,
      (entity) => XML_TEXT_ENTITIES[entity] ?? entity,
    );
  return operatorMessages(output).join('\n\n');
}

function status(item: Record<string, unknown>): ToolStatus {
  const exitCode = item['exitCode'];
  if (typeof exitCode === 'number' && exitCode !== 0) return 'failed';
  return STATUSES[str(item['status'])] ?? null;
}

/** The command as the agent wrote it, without the shell wrapper Codex adds. */
function commandLine(item: Record<string, unknown>): string {
  const actions = Array.isArray(item['commandActions'])
    ? (item['commandActions'] as unknown[]).flatMap((action) =>
        isRecord(action) && typeof action['command'] === 'string'
          ? [action['command']]
          : [],
      )
    : [];
  return actions.length > 0 ? actions.join('\n') : str(item['command']);
}

/** Human provenance comes from native metadata; assistant role alone establishes an agent message. */
function historyMessage(
  row: Record<string, unknown>,
  item: Record<string, unknown>,
): ConversationItem | null {
  const type = String(row['item_type']);
  const text =
    type === 'userMessage'
      ? userText(messageText(texts(item['content'], 'text')))
      : messageText([str(item['text'])]);
  if (!text) return null;
  return {
    id: String(row['item_id']),
    kind: type === 'userMessage' ? 'user' : 'assistant',
    text,
    atMs:
      typeof row['created_at_ms'] === 'number' ? row['created_at_ms'] : null,
    author: messageAuthor(item, text, type),
  };
}

/** A history item as a conversation item; null for items with nothing to show. */
export function codexHistoryItem(
  row: Record<string, unknown>,
): ConversationItem | null {
  const item: unknown = JSON.parse(String(row['item_json']));
  if (!isRecord(item)) return null;
  const id = String(row['item_id']);
  const createdAt = row['created_at_ms'];
  const atMs = typeof createdAt === 'number' ? createdAt : null;
  const type = String(row['item_type']);
  const call = (
    name: string,
    title: string,
    input: unknown,
    output: unknown,
    diff = '',
  ): ConversationItem =>
    toolItem(
      id,
      title,
      {
        name,
        input: asText(input),
        output: asText(output),
        status: status(item),
        ...(diff ? { diff } : {}),
      },
      atMs,
    );
  switch (type) {
    case 'functionCallOutput': {
      const text = appOperatorPrompt(item);
      return text ? { id, kind: 'user', text, atMs } : null;
    }
    case 'userMessage':
    case 'agentMessage':
      return historyMessage(row, item);
    case 'reasoning': {
      const summary = strings(item['summary']);
      const text = reasoningText(
        summary.length > 0 ? summary : strings(item['content']),
      );
      return text ? { id, kind: 'reasoning', text, atMs } : null;
    }
    case 'commandExecution': {
      const command = commandLine(item);
      return call(
        'Kommando',
        toolTitle(command),
        command,
        item['aggregatedOutput'],
      );
    }
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      const name = [str(item['server']), str(item['tool'])]
        .filter(Boolean)
        .join('.');
      const result = isRecord(item['result'])
        ? resultText(item['result']['content'])
        : (item['result'] ?? item['contentItems']);
      return call(
        name || type,
        toolTitle(item['arguments']),
        item['arguments'],
        item['error'] ?? result,
      );
    }
    case 'fileChange': {
      const changes = Array.isArray(item['changes'])
        ? (item['changes'] as unknown[]).filter(isRecord)
        : [];
      return call(
        'Filändring',
        changes.map((change) => str(change['path'])).join(', '),
        changes.map((change) => str(change['path'])).join('\n'),
        '',
        changes.map((change) => str(change['diff'])).join('\n'),
      );
    }
    case 'webSearch':
      return call('Webbsökning', str(item['query']), item['action'], '');
    case 'imageView':
      return call('Bild', str(item['path']), item['path'], '');
    default:
      // Other recorded activity is listed by its type so nothing silently disappears.
      return type === 'contextCompaction' || type === 'hookPrompt'
        ? null
        : call(type, '', '', '');
  }
}

/** Rollout messages carry source role and native routing metadata independently of tool traffic. */
function rolloutMessages(
  payload: Record<string, unknown>,
  id: string,
  atMs: number | null,
): ConversationItem[] {
  const role = payload['role'];
  if (role !== 'user' && role !== 'assistant') return [];
  const written = messageText(
    texts(payload['content'], role === 'user' ? 'input_text' : 'output_text'),
  );
  const text = role === 'user' ? userText(written) : written;
  return text
    ? [
        {
          id,
          kind: role,
          text,
          atMs,
          author: messageAuthor(payload, text, role),
        },
      ]
    : [];
}

/** A rollout `response_item` as a conversation item or the result of an earlier call. */
export function codexRolloutEntries(
  entry: unknown,
  offset: number,
): (ConversationItem | ToolResult)[] {
  if (!isRecord(entry) || entry['type'] !== 'response_item') return [];
  const payload = entry['payload'];
  if (!isRecord(payload)) return [];
  const atMs = timestampMs(entry['timestamp']);
  const id = str(payload['id']) || `b${offset}`;
  const type = payload['type'];
  if (type === 'function_call_output') {
    const text = appOperatorPrompt(payload);
    if (text) return [{ id, kind: 'user', text, atMs }];
  }
  if (type === 'message') return rolloutMessages(payload, id, atMs);
  if (type === 'reasoning') {
    const text = reasoningText(texts(payload['summary'], 'summary_text'));
    return text ? [{ id, kind: 'reasoning', text, atMs }] : [];
  }
  const callId = str(payload['call_id']);
  if (!callId) return [];
  if (type === 'function_call' || type === 'custom_tool_call') {
    const input = payload['arguments'] ?? payload['input'];
    const commands = typeof input === 'string' ? scriptCommands(input) : [];
    return [
      toolItem(
        callId,
        toolTitle(
          commands.length > 0
            ? commands.join('\n')
            : typeof input === 'string'
              ? tryJson(input)
              : input,
        ),
        {
          name:
            commands.length > 0
              ? 'Kommando'
              : str(payload['name']) || 'Verktyg',
          input: commands.length > 0 ? commands.join('\n\n') : asText(input),
          output: '',
          status: null,
          // A patch is recorded as its own text, which already marks each line.
          ...(typeof input === 'string' && input.startsWith('*** Begin Patch')
            ? { diff: input }
            : {}),
        },
        atMs,
      ),
    ];
  }
  if (type === 'function_call_output' || type === 'custom_tool_call_output')
    return [
      {
        resultFor: callId,
        output: resultText(payload['output']),
        failed: false,
      },
    ];
  return [];
}

// Code mode runs commands from a script: `tools.exec_command({cmd: "..."})`.
const SCRIPT_COMMAND = /\bcmd\s*:\s*("(?:[^"\\]|\\.)*")/g;

/** The commands a code-mode script runs, or an empty list for any other script. */
export function scriptCommands(script: string): string[] {
  return [...script.matchAll(SCRIPT_COMMAND)].flatMap((match) => {
    const literal = tryJson(match[1] ?? '');
    return typeof literal === 'string' ? [literal] : [];
  });
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function withDatabase<T>(file: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function itemsOf(rows: readonly Record<string, unknown>[]): ConversationItem[] {
  return rows.flatMap((row) => {
    const item = codexHistoryItem(row);
    return item ? [item] : [];
  });
}

/**
 * Reads the thread from the history database: the latest page, an older page
 * or the items added or updated since `after`. Null when the thread has no
 * history rows or its rollout was written after the latest recorded turn.
 */
function readHistory(
  historyDbPath: string,
  threadId: string,
  cursor: ConversationCursor,
  nowMs: number,
  rolloutMtimeMs: number | null,
): ConversationPage | null {
  if (!existsSync(historyDbPath)) return null;
  return withDatabase(historyDbPath, (db) => {
    if (db.prepare(HAS_HISTORY_SQL).get(threadId) === undefined) return null;
    const recorded = latestTurn(db, threadId);
    // The rollout decides when it is newer, as it does for the chat status.
    if (rolloutMtimeMs !== null && !historyIsCurrent(recorded, rolloutMtimeMs))
      return null;
    const newest = db.prepare(NEWEST_ITEM_SQL).get(threadId)?.['created_at_ms'];
    // A running turn is believed only while the thread keeps recording items.
    const running =
      recorded?.state === 'running' &&
      typeof newest === 'number' &&
      nowMs - newest <= DEFAULT_THRESHOLDS.workingFreshnessMs;
    const updated = parseCursor(cursor.after, 'u');
    if (updated !== null) {
      const rows = db
        .prepare(HISTORY_CHANGES_SQL)
        .all(threadId, updated, PAGE_ITEMS + 1);
      if (rows.length <= PAGE_ITEMS) {
        const last = rows.at(-1)?.['updated_at_ordinal'];
        return {
          items: itemsOf(
            rows.toSorted(
              (a, b) =>
                Number(a['rollout_ordinal']) - Number(b['rollout_ordinal']),
            ),
          ),
          results: [],
          before: null,
          after: `u${typeof last === 'number' ? last : updated}`,
          running,
          delta: true,
        };
      }
    }
    const before = parseCursor(cursor.before, 'o');
    const rows = db
      .prepare(HISTORY_PAGE_SQL)
      .all(threadId, before ?? Number.MAX_SAFE_INTEGER, PAGE_ITEMS + 1);
    const page = rows.slice(0, PAGE_ITEMS);
    const oldest = page.at(-1)?.['rollout_ordinal'];
    const latest = db.prepare(LAST_UPDATE_SQL).get(threadId)?.['updated'];
    return {
      items: itemsOf(page.reverse()),
      results: [],
      before:
        rows.length > PAGE_ITEMS && typeof oldest === 'number'
          ? `o${oldest}`
          : null,
      after:
        before === null ? `u${typeof latest === 'number' ? latest : 0}` : null,
      running: before === null ? running : null,
      delta: false,
    };
  });
}

function rolloutPathOf(stateDbPath: string, threadId: string) {
  const value = withDatabase(stateDbPath, (db) =>
    db.prepare(ROLLOUT_PATH_SQL).get(threadId),
  )?.['rollout_path'];
  if (typeof value !== 'string' || !value) return null;
  return normalizePath(value, DEFAULT_PATH_OPTIONS);
}

// Direct replies carry this header either in the app's delegation or as the first text of a steering message.
const REPLY_HEADER =
  /^(?:<codex_delegation>\r?\n[ \t]*<source_thread_id>[0-9a-f-]{36}<\/source_thread_id>\r?\n[ \t]*<input>(?:From: [^\r\n]+\r?\n\[Roles: [^\r\n]*\]\r?\n)?)?\[bridge message ([0-9a-f-]{36})\] From: Commander-in-Chief \(command-central\.operator\) → To: /u;
const REPLY_SCAN_BYTES = 1024 * 1024;

function recordedReplyId(item: unknown, type: unknown): string | undefined {
  if (!isRecord(item)) return undefined;
  const prompt =
    type === 'functionCallOutput' || type === 'function_call_output'
      ? appDelegation(item)
      : type === 'userMessage' || type === 'steeringUserMessage'
        ? texts(item['content'], 'text')[0]
        : type === 'message' && item['role'] === 'user'
          ? texts(item['content'], 'input_text')[0]
          : undefined;
  return prompt ? REPLY_HEADER.exec(prompt)?.[1] : undefined;
}

/** Read evidence of the exact bridge message in its recipient's native history. */
export async function hasCodexReply(
  { fs, historyDbPath, stateDbPath }: Omit<CodexConversationDeps, 'nowMs'>,
  threadId: string,
  messageId: string,
): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/u.test(messageId)) return false;
  try {
    if (
      existsSync(historyDbPath) &&
      withDatabase(historyDbPath, (db) => {
        const matches = db.prepare(
          "SELECT item_type, item_json FROM thread_items WHERE thread_id = ? AND item_type IN ('functionCallOutput', 'userMessage', 'steeringUserMessage') AND instr(item_json, ?) > 0",
        );
        for (const row of matches.iterate(
          threadId,
          `[bridge message ${messageId}]`,
        ))
          if (
            recordedReplyId(
              JSON.parse(String(row['item_json'])),
              row['item_type'],
            ) === messageId
          )
            return true;
        return false;
      })
    )
      return true;
  } catch {
    // The rollout can contain a reply that is unavailable in the history database.
  }
  try {
    const rollout = rolloutPathOf(stateDbPath, threadId);
    if (!rollout) return false;
    return parseJsonLines(
      await fs.readTail(toWindowsPath(rollout), REPLY_SCAN_BYTES),
    ).some((entry) => {
      if (!isRecord(entry) || entry['type'] !== 'response_item') return false;
      const item = entry['payload'];
      return (
        isRecord(item) && recordedReplyId(item, item['type']) === messageId
      );
    });
  } catch {
    return false;
  }
}

/** More text than any page needs; a larger rollout stays unread rather than filling the memory. */
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
const unpack = promisify(zstdDecompress);

/** Codex packs an older rollout into `<file>.zst` and removes the file. Nothing is added to it after that. */
async function readPackedRollout(
  fs: ReadOnlyFs,
  file: string,
  cursor: ConversationCursor,
): Promise<ConversationPage | null> {
  const packed = `${file}.zst`;
  const stat = await fs.stat(packed);
  if (stat === null) return null;
  if (stat.sizeBytes > MAX_UNPACKED_BYTES)
    throw new Error('Codex rollout too large to unpack');
  if (cursor.after)
    return {
      items: [],
      results: [],
      before: null,
      after: cursor.after,
      running: false,
      delta: true,
    };
  const content = await unpack(await fs.readBytes(packed), {
    maxOutputLength: MAX_UNPACKED_BYTES,
  });
  const before = parseCursor(cursor.before, 'b');
  const page = await readJsonlPage(
    memoryChunks(content),
    file,
    before,
    codexRolloutEntries,
  );
  return {
    items: page.items,
    results: page.results,
    before: page.before,
    after: page.after,
    running: before === null ? false : null,
    delta: false,
  };
}

export interface CodexConversationDeps {
  readonly fs: ReadOnlyFs;
  readonly historyDbPath: string;
  readonly stateDbPath: string;
  readonly nowMs: number;
}

/**
 * Reads the latest page, an older page or the changes since `after`, from
 * the history or the rollout, whichever was written last. Throws when the
 * thread has neither history rows nor a rollout file.
 */
export async function readCodexConversation(
  deps: CodexConversationDeps,
  threadId: string,
  cursor: ConversationCursor,
): Promise<ConversationPage> {
  const rollout = existsSync(deps.stateDbPath)
    ? rolloutPathOf(deps.stateDbPath, threadId)
    : null;
  const file = rollout === null ? null : toWindowsPath(rollout);
  const stat = file === null ? null : await deps.fs.stat(file);
  const history = readHistory(
    deps.historyDbPath,
    threadId,
    cursor,
    deps.nowMs,
    stat?.mtimeMs ?? null,
  );
  if (history !== null) return history;
  if (file !== null && stat === null) {
    const page = await readPackedRollout(deps.fs, file, cursor);
    if (page !== null) return page;
  }
  if (rollout === null || file === null || stat === null)
    throw new Error('Codex thread not found');
  const after = parseCursor(cursor.after, 'b');
  const delta =
    after === null
      ? null
      : await readJsonlDelta(
          deps.fs,
          file,
          after,
          stat.sizeBytes,
          codexRolloutEntries,
        );
  if (delta !== null) {
    // The new lines decide the turn state; without any, it is unchanged until it goes stale.
    const fresh =
      deps.nowMs - stat.mtimeMs <= DEFAULT_THRESHOLDS.workingFreshnessMs;
    const state = lastLifecycleState(delta.values);
    return {
      items: delta.items,
      results: delta.results,
      before: null,
      after: delta.after,
      running: !fresh ? false : state === null ? null : state === 'running',
      delta: true,
    };
  }
  const before = parseCursor(cursor.before, 'b');
  const page = await readJsonlPage(deps.fs, file, before, codexRolloutEntries);
  return {
    items: page.items,
    results: page.results,
    before: page.before,
    after: page.after,
    running:
      before === null
        ? (await readRolloutTurnState(deps.fs, rollout, deps.nowMs))
            .turnState === 'running'
        : null,
    delta: false,
  };
}
