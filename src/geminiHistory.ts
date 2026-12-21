import { readFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { Chat } from '../types';
import type { CentralConfig } from './config';
import { geminiHistoryHomes } from './geminiRuntime';
import type {
  ConversationCursor,
  ConversationPage,
} from '../chat-core/shared/contracts';
import {
  messageText,
  PAGE_ITEMS,
  parseCursor,
} from '../chat-core/main/sources/conversation';

const Session = z.object({
  sessionId: z.uuid(),
  startTime: z.string(),
  lastUpdated: z.string(),
  summary: z.string().optional(),
  messages: z.array(
    z
      .object({
        id: z.string(),
        type: z.string(),
        timestamp: z.string(),
        content: z
          .union([
            z.string(),
            z.array(z.object({ text: z.string().optional() }).passthrough()),
          ])
          .optional(),
      })
      .passthrough(),
  ),
});
type StoredSession = {
  file: string;
  home: string;
  folder: string;
  session: z.infer<typeof Session>;
};
const sessions = new Map<string, Map<string, StoredSession>>();
const sessionFiles = new Map<string, Map<string, string[]>>();
const parsed = new Map<
  string,
  { signature: string; session: z.infer<typeof Session> }
>();

function contentText(
  content: z.infer<typeof Session>['messages'][number]['content'],
): string {
  return messageText(
    typeof content === 'string'
      ? [content]
      : (content ?? []).map((part) => part.text ?? ''),
  );
}

/** Reads a project's own marker, or the CLI's path map for older hashed project directories. */
async function projectFolder(home: string, directory: string): Promise<string> {
  try {
    return (
      await readFile(path.join(home, 'tmp', directory, '.project_root'), 'utf8')
    ).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try {
    const map = z
      .object({ projects: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(await readFile(path.join(home, 'projects.json'), 'utf8')),
      );
    return (
      Object.entries(map.projects).find(
        ([folder, name]) =>
          name === directory ||
          createHash('sha256').update(folder).digest('hex') === directory,
      )?.[0] ?? ''
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
}

/** Reads one project's session files, preserving readable sessions if another file is incomplete. */
async function readProjectHistory(
  home: string,
  project: string,
): Promise<{ records: StoredSession[]; ok: boolean }> {
  const folder = await projectFolder(home, project);
  const directory = path.join(home, 'tmp', project, 'chats');
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { records: [], ok: true };
  }
  const records: StoredSession[] = [];
  let ok = true;
  for (const name of files.filter((file) => /^session-.*\.json$/.test(file))) {
    try {
      const file = path.join(directory, name);
      const info = await stat(file);
      const signature = `${info.mtimeMs}:${info.size}`;
      const cached = parsed.get(file);
      const session =
        cached?.signature === signature
          ? cached.session
          : Session.parse(JSON.parse(await readFile(file, 'utf8')));
      parsed.set(file, { signature, session });
      records.push({ file, home, folder, session });
    } catch {
      ok = false;
    }
  }
  return { records, ok };
}

/** Enumerates tmp/<project>/chats/session-*.json and deduplicates copied sessions by their latest timestamp. */
export async function readGeminiHistory(
  config: CentralConfig,
): Promise<{ chats: Chat[]; ok: boolean }> {
  const found = new Map<string, StoredSession>();
  const copies = new Map<string, string[]>();
  let ok = true;
  const homes = await geminiHistoryHomes(config).catch(() => {
    ok = false;
    return [];
  });
  for (const home of homes) {
    try {
      for (const project of await readdir(path.join(home, 'tmp'), {
        withFileTypes: true,
      })) {
        if (!project.isDirectory()) continue;
        const history = await readProjectHistory(home, project.name);
        if (!history.ok) ok = false;
        for (const record of history.records) {
          copies.set(record.session.sessionId, [
            ...(copies.get(record.session.sessionId) ?? []),
            record.file,
          ]);
          const previous = found.get(record.session.sessionId);
          if (
            !previous ||
            Date.parse(record.session.lastUpdated) >
              Date.parse(previous.session.lastUpdated)
          )
            found.set(record.session.sessionId, record);
        }
      }
    } catch (error) {
      if (
        config.geminiHomes ||
        (error as NodeJS.ErrnoException).code !== 'ENOENT'
      )
        ok = false;
    }
  }
  // A failed source keeps previously resolved files available for reads and replies.
  const available = ok
    ? found
    : new Map([...(sessions.get(config.dataDir) ?? []), ...found]);
  sessions.set(config.dataDir, available);
  if (ok) sessionFiles.set(config.dataDir, copies);
  return {
    ok,
    chats: [...available.values()].map(geminiChat),
  };
}

/** Projects the provider record into dashboard metadata, including a reason when resume lacks a project. */
function geminiChat({ folder, session }: StoredSession): Chat {
  return {
    key: `gemini:${session.sessionId}`,
    source: 'gemini',
    nativeId: session.sessionId,
    title: (
      session.summary ||
      contentText(
        session.messages.find((message) => message.type === 'user')?.content,
      ) ||
      'Namnlös Gemini-chatt'
    )
      .replace(/\s+/gu, ' ')
      .slice(0, 160),
    project: folder || 'Okänt projekt',
    status: 'idle',
    touchedAtMs: Date.parse(session.lastUpdated),
    href: null,
    ...(!folder
      ? {
          replyUnavailableReason:
            'Projektmappen saknas i Geminis historik. Chatten kan läsas och organiseras men kan inte återupptas.',
        }
      : {}),
  };
}

/** Resolves an enumerated id to its native project; arbitrary caller paths are never accepted. */
export async function geminiSession(
  config: CentralConfig,
  id: string,
): Promise<StoredSession> {
  if (!sessions.get(config.dataDir)?.has(id)) await readGeminiHistory(config);
  const resolved = sessions.get(config.dataDir)?.get(id);
  if (!resolved) throw new Error('Gemini session not found');
  return {
    ...resolved,
    session: Session.parse(JSON.parse(await readFile(resolved.file, 'utf8'))),
  };
}

/** Deletion must remove every enumerated copy; an incomplete source read cannot authorize a partial deletion. */
export async function geminiSessionFiles(
  config: CentralConfig,
  id: string,
): Promise<string[]> {
  if (!(await readGeminiHistory(config)).ok)
    throw new Error('Gemini history incomplete');
  const files = sessionFiles.get(config.dataDir)?.get(id);
  if (!files?.length) throw new Error('Gemini session unavailable');
  return files;
}

/** Gemini rewrites its JSON session, so pages use message positions and refreshes return the latest page. */
export async function readGeminiConversation(
  config: CentralConfig,
  id: string,
  cursor: ConversationCursor,
): Promise<ConversationPage> {
  const { session } = await geminiSession(config, id);
  const messages = session.messages.filter(
    (message) => message.type === 'user' || message.type === 'gemini',
  );
  const end = Math.min(
    parseCursor(cursor.before, 'o') ?? messages.length,
    messages.length,
  );
  const start = Math.max(0, end - PAGE_ITEMS);
  return {
    items: messages.slice(start, end).map((message) => ({
      id: message.id,
      kind: message.type === 'user' ? 'user' : 'assistant',
      text: contentText(message.content),
      atMs: Date.parse(message.timestamp),
    })),
    results: [],
    before: start > 0 ? `o${start}` : null,
    after: null,
    running: false,
    delta: false,
  };
}
