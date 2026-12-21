import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { userText } from '../chat-core/main/sources/conversation.ts';

const UNTITLED = 'Chatt utan sparat namn';
const BRIDGE_HEADER = /^\s*\[bridge message [0-9a-f-]{36}\]/iu;
const FILE_REFERENCE_TITLE = /^.{0,48}\bfile:\/\/\/\S+\s*$/iu;

function isTechnicalTitle(title: string): boolean {
  return BRIDGE_HEADER.test(title) || FILE_REFERENCE_TITLE.test(title);
}

/** Usable saved names win; prompt fallbacks omit bridge envelopes and injected metadata. */
export function codexDisplayTitle(
  databaseTitle: string,
  nativeTitle?: string,
): string {
  const savedTitle = nativeTitle?.trim();
  if (savedTitle && !isTechnicalTitle(savedTitle)) return savedTitle;
  const text = userText(
    databaseTitle
      .replace(
        /<(ide_[\w-]+|environment_context|system-reminder)\b[^>]*>[\s\S]*?<\/\1>/giu,
        '',
      )
      .replace(/\[external unsupported block:[^\]]*\]/giu, '')
      .replace(
        /^\s*# Files mentioned by the user:[\s\S]*?^## My request:[\t ]*\r?\n/mu,
        '',
      ),
  ).trim();
  if (
    !text ||
    isTechnicalTitle(text) ||
    /^(?:This session is being continued|Another language model started|<[^>]+>|#{1,6}\s*(?:AGENTS\.md|Files mentioned))/iu.test(
      text,
    )
  )
    return UNTITLED;
  const paragraph = text
    .split(/\n\s*\n/u)[0]!
    .replace(/\s+/gu, ' ')
    .trim();
  if (paragraph.length <= 140) return paragraph;
  const sentence = paragraph.match(/^.{1,139}?[.!?](?=\s|$)/u)?.[0];
  if (sentence) return sentence;
  const prefix = paragraph.slice(0, 137);
  const boundary = prefix.lastIndexOf(' ');
  return `${prefix.slice(0, boundary > 80 ? boundary : prefix.length)}…`;
}

/** Codex's append-only title index is metadata: the last valid name record for an id wins. */
export function parseCodexTitles(text: string): Map<string, string> {
  const titles = new Map<string, string>();
  for (const line of text.split(/\r?\n/u)) {
    try {
      const entry: unknown = JSON.parse(line);
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      if (
        typeof record.id !== 'string' ||
        typeof record.thread_name !== 'string'
      )
        continue;
      titles.set(record.id, record.thread_name.trim());
    } catch {
      /* An unfinished append does not replace the last complete name. */
    }
  }
  return titles;
}

/** The append-only index supports installations that predate the database's explicit name field. */
async function readLegacyTitles(
  codexHome: string,
): Promise<Map<string, string>> {
  try {
    return parseCodexTitles(
      await readFile(path.join(codexHome, 'session_index.jsonl'), 'utf8'),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw new Error('Codex title index unavailable');
  }
}

/** Reads saved names and preview fallbacks in place; a technical title must not hide the original task preview. */
async function readDatabaseTitles(codexHome: string) {
  const titles = {
    names: new Map<string, string>(),
    fallback: new Map<string, string>(),
  };
  const file = path.join(codexHome, 'state_5.sqlite');
  try {
    await stat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return titles;
    throw error;
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const columns = db.prepare('PRAGMA table_info(threads)').all();
    const hasName = columns.some((column) => column['name'] === 'name');
    const hasPreview = columns.some((column) => column['name'] === 'preview');
    if (!hasName && !hasPreview) return titles;
    for (const row of db
      .prepare(
        `SELECT id, ${hasName ? 'name' : 'NULL'} AS name, ${hasPreview ? 'preview' : 'NULL'} AS preview, title FROM threads`,
      )
      .all()) {
      const id = row['id'];
      if (typeof id !== 'string') continue;
      if (typeof row['name'] === 'string' && row['name'].trim()) {
        titles.names.set(id, row['name'].trim());
        continue;
      }
      if (typeof row['preview'] !== 'string') continue;
      if (
        codexDisplayTitle(
          typeof row['title'] === 'string' ? row['title'] : '',
        ) !== UNTITLED
      )
        continue;
      const preview = codexDisplayTitle(row['preview']);
      if (preview !== UNTITLED) titles.fallback.set(id, preview);
    }
    return titles;
  } finally {
    db.close();
  }
}

/** Saved names precede legacy names and then meaningful previews; unreadable stores fail explicitly. */
export async function readCodexTitles(
  codexHome: string,
): Promise<Map<string, string>> {
  try {
    const [legacy, current] = await Promise.all([
      readLegacyTitles(codexHome),
      readDatabaseTitles(codexHome),
    ]);
    return new Map([...current.fallback, ...legacy, ...current.names]);
  } catch {
    throw new Error('Codex title metadata unavailable');
  }
}
