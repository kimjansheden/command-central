import type {
  ConversationItem,
  ReadOnlyFs,
  ToolCall,
  ToolResult,
} from '../../shared/contracts';

/**
 * Shared pieces of the conversation readers: which text counts as a message,
 * how tool calls are summarized, and how a JSON Lines transcript is paged from
 * its end without reading the whole file.
 */

/** Items per page in the reading view. */
export const PAGE_ITEMS = 60;
/** Longer messages are cut so one page stays small. */
const MAX_MESSAGE_CHARS = 40_000;
const MAX_INPUT_CHARS = 2_000;
const MAX_OUTPUT_CHARS = 4_000;
const CHUNK_BYTES = 256 * 1024;
/** Bytes one page may scan before it returns what it has and a cursor to continue. */
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
/** Appended bytes a change read handles; more than this reads the latest page instead. */
export const MAX_DELTA_BYTES = 1024 * 1024;

// Context the apps inject into the user's turn; the user did not write it.
const INJECTED = [
  /^<(system-reminder|environment_context|user_instructions|permissions|turn_aborted|command-|local-command|task-notification)/,
  /^# AGENTS\.md instructions/,
  // The prompt the bridge gives a turn it starts in a sleeping chat; the message itself follows through a hook.
  /^(?:Claude|Agent) Channel Bridge has pending (?:external-agent )?messages\./,
];

/** The sender name the bridge gives the human; Command Central sends as this role. */
const OPERATOR = 'Commander-in-Chief';
// `[bridge message <id>] From: <name> (<address>) → To: <name>`, then the body.
const BRIDGE_HEADER =
  /\[bridge message [0-9a-f-]{36}\] From: ([^\n(]+?) \([^)\n]*\) → To: [^\n]*\n/g;
// The role and boundary notes the bridge appends after the body.
const BRIDGE_END = /\n\s*\n\[(?:Roles|Bridge boundary):|<\/input>/;
// The body the bridge delivers for a message that the wake prompt already shows.
const SHOWN_BODY = '(message text shown in the prompt above)';
// Claude Desktop records the wake text of the bridge's FileChanged hook inside a task notification.
const DESKTOP_WAKE =
  /^<task-notification>[\s\S]*?Stop hook blocking error from command "FileChanged": ([\s\S]*?)\s*(?:<\/system-reminder>)?$/;

// Argument names that usually say what a call is about, in order of preference.
const TITLE_KEYS = [
  'description',
  'command',
  'file_path',
  'path',
  'pattern',
  'url',
  'query',
  'skill',
  'prompt',
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** A Desktop wake notification as the operator's bridge messages in it; any other notification stays injected context. */
function unwrapDesktopWake(block: string): string {
  const wake = DESKTOP_WAKE.exec(block);
  return wake ? operatorMessages(wake[1] ?? '').join('\n\n') : block;
}

/** Joins the text blocks the user or model wrote; injected context is dropped. */
export function messageText(blocks: readonly string[]): string {
  return clip(
    blocks
      .map((block) => unwrapDesktopWake(block.trim()))
      .filter((block) => block && !INJECTED.some((rule) => rule.test(block)))
      .join('\n\n')
      // Runs of empty lines read as one paragraph break, as in the apps.
      .replace(/\n\s*\n(\s*\n)+/g, '\n\n'),
    MAX_MESSAGE_CHARS,
  );
}

/** The bodies of the bridge messages in `text` that the human operator wrote, without the bridge's envelope. */
export function operatorMessages(text: string): string[] {
  const headers = [...text.matchAll(BRIDGE_HEADER)];
  return headers.flatMap((header, index) => {
    if (header[1] !== OPERATOR) return [];
    const start = header.index + header[0].length;
    const rest = text.slice(start, headers[index + 1]?.index ?? text.length);
    const end = rest.search(BRIDGE_END);
    const body = messageText([end === -1 ? rest : rest.slice(0, end)]);
    return body && body !== SHOWN_BODY ? [body] : [];
  });
}

/** A prompt as its author wrote it: one delivered as the operator's bridge message shows only its body. */
export function userText(text: string): string {
  const bodies = operatorMessages(text);
  return bodies.length > 0 ? bodies.join('\n\n') : text;
}

/** Reasoning summary lines without their Markdown emphasis. */
export function reasoningText(lines: readonly string[]): string {
  return clip(
    lines
      .map((line) => line.replace(/\*\*/g, '').trim())
      .filter(Boolean)
      .join('\n'),
    MAX_MESSAGE_CHARS,
  );
}

/** Arguments or output as readable text: strings as they are, anything else as JSON. */
export function asText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

/** The text parts of a tool result, which is a string or a list of content blocks. */
export function resultText(content: unknown): string {
  if (!Array.isArray(content)) return asText(content);
  return (content as unknown[])
    .map((block) =>
      isRecord(block) && typeof block['text'] === 'string'
        ? block['text']
        : isRecord(block) && typeof block['type'] === 'string'
          ? `[${block['type']}]`
          : '',
    )
    .filter(Boolean)
    .join('\n');
}

/** One line saying what a call is about, taken from its most telling argument. */
export function toolTitle(input: unknown): string {
  if (typeof input === 'string') return firstLine(input);
  if (!isRecord(input)) return '';
  for (const key of TITLE_KEYS) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return firstLine(value);
  }
  const first = Object.values(input).find(
    (value) => typeof value === 'string' && value.trim(),
  );
  return typeof first === 'string' ? firstLine(first) : '';
}

/** The first line that says something, skipping openers such as a here-string's `@'`. */
function firstLine(text: string): string {
  const lines = text.split('\n').map((line) => line.trim());
  return clip(
    lines.find((line) => /[\p{L}\p{N}_]{3}/u.test(line)) ?? lines[0] ?? '',
    200,
  );
}

/** Unchanged lines shown on each side of a change. */
const DIFF_CONTEXT = 2;

function textLines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

/** A replacement as diff lines: the lines both texts share at their ends are context, the rest is removed and added. */
function lineDiff(before: string, after: string): string[] {
  const old = textLines(before);
  const next = textLines(after);
  const shorter = Math.min(old.length, next.length);
  let head = 0;
  while (head < shorter && old[head] === next[head]) head++;
  let tail = 0;
  while (
    tail < shorter - head &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  )
    tail++;
  const end = old.length - tail;
  return [
    ...old.slice(Math.max(0, head - DIFF_CONTEXT), head).map((l) => ` ${l}`),
    ...old.slice(head, end).map((line) => `-${line}`),
    ...next.slice(head, next.length - tail).map((line) => `+${line}`),
    ...old.slice(end, end + DIFF_CONTEXT).map((line) => ` ${line}`),
  ];
}

/**
 * The line changes of a call whose arguments replace text in a file
 * (`old_string` and `new_string`, alone or in `edits`) or write a whole file
 * (`file_path` and `content`). Empty when the arguments do neither.
 */
export function editDiff(input: unknown): string {
  if (!isRecord(input)) return '';
  const edits = Array.isArray(input['edits'])
    ? (input['edits'] as unknown[]).filter(isRecord)
    : [input];
  const changes = edits.flatMap((edit) =>
    typeof edit['old_string'] === 'string' &&
    typeof edit['new_string'] === 'string'
      ? [lineDiff(edit['old_string'], edit['new_string'])]
      : [],
  );
  if (
    changes.length === 0 &&
    typeof input['file_path'] === 'string' &&
    typeof input['content'] === 'string'
  )
    changes.push(lineDiff('', input['content']));
  return changes.map((lines) => lines.join('\n')).join('\n@@\n');
}

/** A tool call item with its input, output and line changes shortened for the page. */
export function toolItem(
  id: string,
  title: string,
  call: ToolCall,
  atMs: number | null,
): ConversationItem {
  return {
    id,
    kind: 'tool',
    text: title,
    atMs,
    tool: {
      ...call,
      input: clip(call.input, MAX_INPUT_CHARS),
      output: clip(call.output, MAX_OUTPUT_CHARS),
      ...(call.diff ? { diff: clip(call.diff, MAX_OUTPUT_CHARS) } : {}),
    },
  };
}

/** Epoch milliseconds from an ISO timestamp, or null. */
export function timestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** Turns one parsed transcript line into its items and tool results. */
export type EntryReader = (
  entry: unknown,
  byteOffset: number,
) => readonly (ConversationItem | ToolResult)[];

type Line = {
  readonly offset: number;
  readonly value: unknown;
  readonly entries: readonly (ConversationItem | ToolResult)[];
};

function isResult(entry: ConversationItem | ToolResult): entry is ToolResult {
  return 'resultFor' in entry;
}

function itemCount(line: Line): number {
  return line.entries.filter((entry) => !isResult(entry)).length;
}

/** The parsed lines of a chunk that starts at `offset`; a half-written or cut line carries nothing. */
function parseLines(
  text: string,
  offset: number,
  readEntry: EntryReader,
): Line[] {
  const lines: Line[] = [];
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        const value = JSON.parse(trimmed) as unknown;
        lines.push({ offset, value, entries: readEntry(value, offset) });
      } catch {
        // Intentionally skipped: see the doc comment above.
      }
    }
    offset += Buffer.byteLength(raw, 'utf8') + 1;
  }
  return lines;
}

/** Fills each tool call with the outcome recorded for it; outcomes of other calls are returned apart. */
function withResults(lines: readonly Line[]): {
  items: ConversationItem[];
  results: ToolResult[];
} {
  const results = new Map<string, ToolResult>();
  for (const line of lines)
    for (const entry of line.entries)
      if (isResult(entry)) results.set(entry.resultFor, entry);
  const items = lines.flatMap((line) =>
    line.entries.flatMap((entry): ConversationItem[] => {
      if (isResult(entry)) return [];
      const result = results.get(entry.id);
      if (!result || !entry.tool) return [entry];
      results.delete(entry.id);
      return [
        {
          ...entry,
          tool: {
            ...entry.tool,
            output: clip(result.output, MAX_OUTPUT_CHARS),
            status: result.failed ? 'failed' : 'completed',
          },
        },
      ];
    }),
  );
  return {
    items,
    results: [...results.values()].map((result) => ({
      ...result,
      output: clip(result.output, MAX_OUTPUT_CHARS),
    })),
  };
}

/** Where a change read continues: after the last complete line of the newest chunk. */
function lineEnd(text: string, endByte: number): number {
  return endByte - Buffer.byteLength(text.slice(text.lastIndexOf('\n') + 1));
}

export interface JsonlRead {
  readonly items: ConversationItem[];
  readonly results: ToolResult[];
  readonly before: string | null;
  readonly after: string | null;
  /** The parsed lines, oldest first, for callers that read the turn state from them. */
  readonly values: readonly unknown[];
}

/**
 * Reads the items on the lines that end before byte `before` (null: end of
 * file), walking back in chunks until the page holds `PAGE_ITEMS` items. Lines
 * are kept whole; the cursor of the next page is the byte offset of the oldest
 * returned line, so pages never overlap. A latest page also returns the byte
 * after its last complete line as the cursor for change reads.
 */
export async function readJsonlPage(
  fs: Pick<ReadOnlyFs, 'readChunkBefore'>,
  filePath: string,
  before: number | null,
  readEntry: EntryReader,
): Promise<JsonlRead> {
  const lines: Line[] = [];
  let count = 0;
  let end = before;
  let after: number | null = null;
  let scanned = 0;
  while (end !== 0 && count < PAGE_ITEMS && scanned < MAX_SCAN_BYTES) {
    let size = CHUNK_BYTES;
    let chunk = await fs.readChunkBefore(filePath, end, size);
    // A line longer than the chunk, such as a prompt with pasted images, comes
    // back empty; read further back from the same end until it fits.
    while (chunk.text === '' && chunk.startByte > 0 && size < MAX_SCAN_BYTES) {
      size *= 2;
      chunk = await fs.readChunkBefore(filePath, end, size);
    }
    if (before === null && after === null)
      after = lineEnd(chunk.text, chunk.endByte);
    const read = parseLines(chunk.text, chunk.startByte, readEntry);
    lines.unshift(...read);
    count += read.reduce((sum, line) => sum + itemCount(line), 0);
    scanned += size;
    end = chunk.startByte;
  }
  // Keep the newest lines that together hold at least one page of items.
  let kept = 0;
  let first = lines.length;
  while (first > 0 && kept < PAGE_ITEMS) {
    first -= 1;
    kept += itemCount(lines[first]!);
  }
  const page = lines.slice(first);
  const cursor = first > 0 ? (page[0]?.offset ?? 0) : (end ?? 0);
  return {
    ...withResults(page.filter((line) => line.entries.length > 0)),
    before: cursor > 0 ? `b${cursor}` : null,
    after: after === null ? null : `b${after}`,
    values: page.map((line) => line.value),
  };
}

/**
 * Reads what was appended after byte `after`, which is a line boundary from
 * an earlier read. Returns null when the file shrank or more than
 * `MAX_DELTA_BYTES` were appended; the caller then reads the latest page.
 */
export async function readJsonlDelta(
  fs: ReadOnlyFs,
  filePath: string,
  after: number,
  sizeBytes: number,
  readEntry: EntryReader,
): Promise<JsonlRead | null> {
  if (sizeBytes < after || sizeBytes - after > MAX_DELTA_BYTES) return null;
  if (sizeBytes === after)
    return {
      items: [],
      results: [],
      before: null,
      after: `b${after}`,
      values: [],
    };
  const chunk = await fs.readChunkBefore(
    filePath,
    sizeBytes,
    sizeBytes - after,
  );
  if (chunk.startByte !== after) return null;
  const lines = parseLines(chunk.text, chunk.startByte, readEntry);
  return {
    ...withResults(lines.filter((line) => line.entries.length > 0)),
    before: null,
    after: `b${lineEnd(chunk.text, chunk.endByte)}`,
    values: lines.map((line) => line.value),
  };
}

/**
 * Reads a cursor of the given kind: `b` byte offsets in a transcript, `o`
 * history ordinals of a page, `u` history update ordinals of a change read.
 * Null when it is absent or of another kind.
 */
export function parseCursor(
  cursor: string | undefined,
  kind: 'b' | 'o' | 'u',
): number | null {
  if (cursor === undefined || !cursor.startsWith(kind)) return null;
  const value = Number(cursor.slice(1));
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid conversation cursor');
  return value;
}
