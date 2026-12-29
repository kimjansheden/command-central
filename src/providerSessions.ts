import { open, readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Chat } from '../types';
import type {
  ConversationCursor,
  ConversationPage,
} from '../chat-core/shared/contracts';
import {
  PAGE_ITEMS,
  parseCursor,
} from '../chat-core/main/sources/conversation';
import { extraNames, type ExtraSource } from '../shared/extraSources';
import { providerFiles } from './providerConsole';

type Row = Record<string, unknown>;
function object(value: unknown): Row {
  return value && typeof value === 'object' ? (value as Row) : {};
}
function parse(line: string) {
  try {
    return object(JSON.parse(line));
  } catch {
    return {};
  }
}
function string(v: unknown) {
  return typeof v === 'string' ? v : '';
}
function visible(
  row: Row,
):
  | { kind: 'assistant' | 'user'; text: string; atMs: number | null }
  | undefined {
  if (row.synthetic_reason) return;
  const message = object(row.message),
    event = object(object(row.payload).event);
  let role = string(message.role || row.role || row.type);
  let body = message.content ?? row.content;
  if (row.payload_type === 'runtime.session') {
    if (event.kind === 'started') {
      role = 'user';
      body = event.prompt;
    }
    if (event.kind === 'assistant_message_committed') {
      role = 'assistant';
      body = event.text;
    }
  }
  if (role === 'USER_INPUT') role = 'user';
  if (role === 'PLANNER_RESPONSE') role = 'assistant';
  if (role !== 'assistant' && role !== 'user') return;
  const text = Array.isArray(body)
    ? body
        .map(object)
        .filter(
          (p) =>
            p.type === 'text' ||
            p.type === 'input_text' ||
            p.type === 'output_text',
        )
        .map((p) => string(p.text))
        .join('')
    : string(body);
  if (text.trim())
    return {
      kind: role,
      text,
      atMs: Date.parse(string(row.timestamp || row.created_at)) || null,
    };
}

async function activity(file: string) {
  const handle = await open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, 65536));
    await handle.read(buffer, 0, buffer.length, size - buffer.length);
    for (const line of buffer.toString().split('\n').reverse()) {
      const change = string(
        object(object(parse(line).params).update).sessionUpdate,
      );
      if (!change || change === 'hook_execution') continue;
      if (/^turn_(completed|cancelled|failed|ended)/.test(change))
        return 'idle';
      return Date.now() - mtimeMs < 90000 ? 'working' : 'unknown';
    }
    return 'unknown';
  } finally {
    await handle.close();
  }
}

async function describe(
  source: ExtraSource,
  id: string,
  file: string,
  time: number,
) {
  let project = String(extraNames[source]),
    title = project + ' · ' + id.slice(0, 8),
    status = 'unknown',
    model = '';
  if (source === 'grok') {
    const dir = path.dirname(file);
    const meta = parse(
      await readFile(path.join(dir, 'summary.json'), 'utf8').catch(() => ''),
    );
    const info = object(meta.info);
    if (info.id && info.id !== id) return;
    project = string(info.cwd) || string(meta.git_root_dir) || project;
    const prefix = meta.session_kind === 'subagent' ? 'Underagent · ' : '';
    title =
      prefix +
      (string(meta.generated_title) || string(meta.session_summary) || title);
    model = string(meta.current_model_id);
    status = await activity(path.join(dir, 'updates.jsonl')).catch(
      () => 'unknown',
    );
  }
  const chat: Chat = {
    key: source + ':' + id,
    nativeId: id,
    source,
    title: title.slice(0, 200),
    project,
    status,
    touchedAtMs: time,
    href: null,
    replyUnavailableReason: 'Öppna sessionen i Agentverktyg för att fortsätta.',
  };
  return {
    ...chat,
    ...(model ? { model } : {}),
    canArchive: false,
    canStop: false,
  };
}

export async function listExtra(home: string, source: ExtraSource) {
  const files = await providerFiles(source, home);
  const chats: Chat[] = [];
  for (const [id, item] of files) {
    const chat = await describe(source, id, item.file, item.time);
    if (chat) chats.push(chat);
  }
  return chats;
}

export async function extraPage(
  home: string,
  source: ExtraSource,
  id: string,
  cursor: ConversationCursor,
): Promise<ConversationPage> {
  const entry = (await providerFiles(source, home)).get(id);
  if (!entry) throw Error('Sessionen hittades inte.');
  const rows: ConversationPage['items'][number][] = [];
  const lines = createInterface({
    input: createReadStream(entry.file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  const limit = parseCursor(cursor.before, 'o') ?? Infinity;
  let count = 0;
  for await (const line of lines) {
    const value = visible(parse(line));
    if (!value) continue;
    rows.push({ id: 'msg-' + count, ...value });
    count++;
    if (rows.length > PAGE_ITEMS) rows.shift();
    if (count >= limit) break;
  }
  const start = count - rows.length;
  const running =
    source === 'grok' &&
    (await activity(path.join(path.dirname(entry.file), 'updates.jsonl')).catch(
      () => 'unknown',
    )) === 'working';
  return {
    items: rows,
    results: [],
    before: start ? 'o' + start : null,
    after: null,
    running,
    delta: false,
  };
}
