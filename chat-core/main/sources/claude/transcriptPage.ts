import path from 'node:path';

import {
  DEFAULT_THRESHOLDS,
  type ConversationCursor,
  type ConversationItem,
  type ConversationPage,
  type ReadOnlyFs,
  type ToolResult,
} from '../../../shared/contracts';
import {
  asText,
  editDiff,
  isRecord,
  messageText,
  operatorMessages,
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
import { parseClaudeSessionFile } from './sessionFile';
import { messageAuthor } from '../messageAuthor';
import {
  classify,
  readTranscriptTurnState,
  TranscriptLocator,
} from './transcriptTail';

/**
 * Pages the conversation of one Claude chat from its CLI transcript, which is
 * read from its end. Claude Desktop's session file names the transcript of a
 * Desktop chat.
 */

const SAFE_DESKTOP_ID = /^local_[A-Za-z0-9-]{1,64}$/;

/** A user entry: the prompt's text, or the results of the tool calls it answers. */
function userEntries(
  id: string,
  content: unknown,
  atMs: number | null,
): (ConversationItem | ToolResult)[] {
  if (typeof content === 'string') {
    const text = userText(messageText([content]));
    return text ? [{ id, kind: 'user', text, atMs }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks = content.filter(isRecord);
  const results: ToolResult[] = blocks.flatMap((block) =>
    block['type'] === 'tool_result' && typeof block['tool_use_id'] === 'string'
      ? [
          {
            resultFor: block['tool_use_id'],
            output: resultText(block['content']),
            failed: block['is_error'] === true,
          },
        ]
      : [],
  );
  if (results.length > 0) return results;
  const text = userText(
    messageText(
      blocks.flatMap((block) =>
        block['type'] === 'text' && typeof block['text'] === 'string'
          ? [block['text']]
          : [],
      ),
    ),
  );
  return text ? [{ id, kind: 'user', text, atMs }] : [];
}

/** The operator's bridge messages that a hook delivered into a running turn, as the operator's own messages. */
function hookMessages(
  id: string,
  attachment: unknown,
  atMs: number | null,
): ConversationItem[] {
  if (
    !isRecord(attachment) ||
    attachment['type'] !== 'hook_additional_context' ||
    !Array.isArray(attachment['content'])
  )
    return [];
  return (attachment['content'] as unknown[])
    .filter((block): block is string => typeof block === 'string')
    .flatMap(operatorMessages)
    .map((text, index) => ({
      id: index === 0 ? id : `${id}:${index}`,
      kind: 'user',
      author: 'unknown',
      text,
      atMs,
    }));
}

/** User entries whose native metadata marks a person as the author. */
function humanEntries(
  id: string,
  content: unknown,
  atMs: number | null,
): (ConversationItem | ToolResult)[] {
  return userEntries(id, content, atMs).map((item) =>
    'kind' in item ? { ...item, author: 'human' as const } : item,
  );
}

/**
 * An assistant entry's blocks in order: written thinking, text and tool calls.
 * With `updates`, the app shows written thinking as the agent's progress
 * messages and stores hidden reasoning without text, so that thinking is a
 * message.
 */
function assistantEntries(
  id: string,
  content: unknown,
  atMs: number | null,
  updates: boolean,
): ConversationItem[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter(isRecord)
    .flatMap((block, index): ConversationItem[] => {
      const blockId = index === 0 ? id : `${id}:${index}`;
      if (block['type'] === 'text' && typeof block['text'] === 'string') {
        const text = messageText([block['text']]);
        return text ? [{ id: blockId, kind: 'assistant', text, atMs }] : [];
      }
      // Thinking is often stored without its text; only written thinking is shown.
      if (
        block['type'] === 'thinking' &&
        typeof block['thinking'] === 'string'
      ) {
        if (updates) {
          const text = messageText([block['thinking']]);
          return text ? [{ id: blockId, kind: 'assistant', text, atMs }] : [];
        }
        const text = reasoningText([block['thinking']]);
        return text ? [{ id: blockId, kind: 'reasoning', text, atMs }] : [];
      }
      if (block['type'] === 'tool_use' && typeof block['id'] === 'string') {
        const name =
          typeof block['name'] === 'string' ? block['name'] : 'Verktyg';
        const diff = editDiff(block['input']);
        return [
          toolItem(
            block['id'],
            toolTitle(block['input']),
            {
              name,
              input: asText(block['input']),
              output: '',
              status: null,
              ...(diff ? { diff } : {}),
            },
            atMs,
          ),
        ];
      }
      return [];
    });
}

/** Prompts, the operator's bridge messages, replies, written thinking, tool calls and their results; meta and sidechain entries are skipped. */
export function claudeTranscriptEntries(
  entry: unknown,
  offset: number,
): (ConversationItem | ToolResult)[] {
  if (!isRecord(entry) || entry['isMeta'] === true || entry['isSidechain'])
    return [];
  const type = entry['type'];
  const message = entry['message'];
  const content = isRecord(message) ? message['content'] : null;
  const id = typeof entry['uuid'] === 'string' ? entry['uuid'] : `b${offset}`;
  const atMs = timestampMs(entry['timestamp']);
  if (type === 'queued_command') {
    const origin = entry['origin'];
    if (
      !isRecord(origin) ||
      origin['kind'] !== 'human' ||
      entry['humanTurn'] !== true
    )
      return [];
    return humanEntries(id, entry['content'] ?? content, atMs);
  }
  if (type === 'user')
    return userEntries(id, content, atMs).map((item) =>
      'kind' in item && item.kind === 'user'
        ? { ...item, author: messageAuthor(entry, item.text) }
        : item,
    );
  if (type === 'assistant')
    return assistantEntries(
      id,
      content,
      atMs,
      entry['thinkingDisplay'] === 'updates',
    );
  if (type === 'attachment') {
    const attachment = entry['attachment'];
    // A prompt typed while a turn runs is stored as a queued command; task notifications are not prompts.
    if (
      isRecord(attachment) &&
      attachment['type'] === 'queued_command' &&
      attachment['commandMode'] === 'prompt' &&
      isRecord(attachment['origin']) &&
      attachment['origin']['kind'] === 'human'
    )
      return humanEntries(id, attachment['prompt'], atMs);
    return hookMessages(id, attachment, atMs);
  }
  return [];
}

/** Finds `<root>/<account>/<org>/<desktopId>.json` by stat, without reading other session files. */
export async function findSessionFile(
  fs: ReadOnlyFs,
  sessionRoots: readonly string[],
  desktopId: string,
): Promise<string | null> {
  for (const root of sessionRoots) {
    for (const account of await fs.listDir(root)) {
      if (!account.isDirectory) continue;
      const accountDir = path.win32.join(root, account.name);
      for (const org of await fs.listDir(accountDir)) {
        if (!org.isDirectory) continue;
        const file = path.win32.join(accountDir, org.name, `${desktopId}.json`);
        if ((await fs.stat(file))?.isFile) return file;
      }
    }
  }
  return null;
}

export interface ClaudeTranscriptDeps {
  readonly fs: ReadOnlyFs;
  readonly transcriptRoot: string;
  readonly nowMs: number;
}

export interface ClaudeConversationDeps extends ClaudeTranscriptDeps {
  readonly sessionRoots: readonly string[];
}

/** Pages a Desktop chat through its session file; throws when the chat or its transcript cannot be found. */
export async function readClaudeConversation(
  deps: ClaudeConversationDeps,
  desktopId: string,
  cursor: ConversationCursor,
): Promise<ConversationPage> {
  if (!SAFE_DESKTOP_ID.test(desktopId)) throw new Error('Invalid Claude id');
  const sessionFile = await findSessionFile(
    deps.fs,
    deps.sessionRoots,
    desktopId,
  );
  if (sessionFile === null) throw new Error('Claude session not found');
  const record = parseClaudeSessionFile(await deps.fs.readText(sessionFile));
  return readClaudeTranscript(
    deps,
    record.cliSessionId,
    [record.originCwd, record.cwd],
    cursor,
  );
}

/**
 * Reads the latest page, an older page or the lines appended since `after` of
 * one CLI session, looked up first in the folders named after `cwds`. Throws
 * when its transcript cannot be found.
 */
export async function readClaudeTranscript(
  deps: ClaudeTranscriptDeps,
  cliSessionId: string | null,
  cwds: readonly (string | null)[],
  cursor: ConversationCursor,
): Promise<ConversationPage> {
  const transcript = await new TranscriptLocator(
    deps.fs,
    deps.transcriptRoot,
  ).locate(cliSessionId, cwds);
  if (transcript === null) throw new Error('Claude transcript not found');
  const after = parseCursor(cursor.after, 'b');
  if (after !== null) {
    const stat = await deps.fs.stat(transcript);
    const delta =
      stat === null
        ? null
        : await readJsonlDelta(
            deps.fs,
            transcript,
            after,
            stat.sizeBytes,
            claudeTranscriptEntries,
          );
    if (stat !== null && delta !== null) {
      // The new lines decide the turn state; without any, it is unchanged until it goes stale.
      const fresh =
        deps.nowMs - stat.mtimeMs <= DEFAULT_THRESHOLDS.workingFreshnessMs;
      const verdict = classify(delta.values);
      return {
        items: delta.items,
        results: delta.results,
        before: null,
        after: delta.after,
        running: !fresh
          ? false
          : verdict === null
            ? null
            : verdict === 'in-flight',
        delta: true,
      };
    }
  }
  const before = parseCursor(cursor.before, 'b');
  const page = await readJsonlPage(
    deps.fs,
    transcript,
    before,
    claudeTranscriptEntries,
  );
  return {
    items: page.items,
    results: page.results,
    before: page.before,
    after: page.after,
    running:
      before === null
        ? (await readTranscriptTurnState(deps.fs, transcript, deps.nowMs))
            .turnState === 'running'
        : null,
    delta: false,
  };
}
