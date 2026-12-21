import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import type { Chat, SearchMatch, SearchResults } from '../types';
import type { CentralConfig } from './config';
import { centralConfigDigest } from './config';
import { normalizeSearch, searchTerms } from '../shared/search';
import { conversationMessages, type ReadPage } from './conversationText';
import {
  forgetSemanticChats,
  scheduleSemanticIndex,
  semanticMatches,
  semanticStatus,
} from './semanticSearch';

/** Semantic neighbours added to the literal hits of one query. */
const SEMANTIC_LIMIT = 20;
/**
 * How long a search response waits for semantic hits. The embedding worker
 * runs below normal priority, so on a busy machine its cold start or a running
 * bulk batch can take minutes; literal hits never wait for that. The query's
 * vector keeps computing and a later poll fuses its hits.
 */
export const SEMANTIC_WAIT_MS = 1000;
/** The usual Reciprocal Rank Fusion constant; it damps the weight of the very first ranks. */
const RRF_K = 60;
type IndexState = {
  chats: Chat[];
  running: boolean;
  dirty: boolean;
  failed: Set<string>;
  indexed: number;
};
const states = new Map<string, IndexState>();

/** The rebuildable index lives beside the collection, never in a provider's store. */
function openIndex(config: CentralConfig): DatabaseSync {
  const db = new DatabaseSync(path.join(config.dataDir, 'search.sqlite'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (key TEXT PRIMARY KEY, signature TEXT, body TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(body, tokenize='trigram');
  `);
  return db;
}

/** Semantic settings affect only the machine-local vector index, never the literal index. */
function signature(config: CentralConfig, chat: Chat): string {
  return JSON.stringify([
    centralConfigDigest({ ...config, semanticSearch: undefined }),
    chat.touchedAtMs,
    chat.title,
    chat.project,
  ]);
}

/** Literal search text: chat identity plus every user and assistant message. */
async function conversationText(chat: Chat, read: ReadPage): Promise<string> {
  const messages = await conversationMessages(chat, read);
  return normalizeSearch(
    [chat.title, chat.project, chat.nativeId, ...messages].join('\n'),
  );
}

/** Atomically replaces one completed chat; a failed read retains its previous searchable content. */
function saveDocument(config: CentralConfig, chat: Chat, body: string): void {
  const db = openIndex(config);
  try {
    db.exec('BEGIN');
    db.prepare(
      'DELETE FROM search WHERE rowid IN (SELECT rowid FROM documents WHERE key = ?)',
    ).run(chat.key);
    db.prepare(
      'INSERT INTO documents(key, signature, body) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET signature=excluded.signature, body=excluded.body',
    ).run(chat.key, signature(config, chat), body);
    db.prepare(
      'INSERT INTO search(rowid, body) SELECT rowid, body FROM documents WHERE key = ?',
    ).run(chat.key);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

/** Yields between pages so typing, reading and family actions stay responsive during the first build. */
async function updateIndex(
  config: CentralConfig,
  state: IndexState,
  read: ReadPage,
): Promise<void> {
  state.running = true;
  try {
    do {
      state.dirty = false;
      state.failed.clear();
      const db = openIndex(config);
      const saved = new Map(
        db
          .prepare('SELECT key, signature FROM documents')
          .all()
          .map((row) => [String(row['key']), String(row['signature'])]),
      );
      db.close();
      state.indexed = state.chats.filter(
        (chat) => saved.get(chat.key) === signature(config, chat),
      ).length;
      for (const chat of state.chats) {
        try {
          if (saved.get(chat.key) !== signature(config, chat)) {
            saveDocument(config, chat, await conversationText(chat, read));
            state.indexed += 1;
          }
        } catch {
          state.failed.add(chat.key);
        }
        await setImmediate();
      }
    } while (state.dirty);
  } finally {
    state.running = false;
  }
}

/** Indexes nonarchived chats after a snapshot; archived keys leave search immediately, including during source failures. No provider inference runs. */
export function scheduleSearchIndex(
  config: CentralConfig,
  chats: Chat[],
  read: ReadPage,
  unavailableSources: string[] = [],
): void {
  const active = chats.filter((chat) => !chat.archived);
  let state = states.get(config.dataDir);
  if (!state) {
    state = {
      chats: active,
      running: false,
      dirty: false,
      failed: new Set(),
      indexed: 0,
    };
    states.set(config.dataDir, state);
  }
  const current = new Set(chats.map((chat) => chat.key));
  state.chats = [
    ...active,
    ...state.chats.filter(
      (chat) =>
        !chat.archived &&
        unavailableSources.includes(chat.source) &&
        !current.has(chat.key),
    ),
  ];
  state.dirty = true;
  if (!state.running)
    void updateIndex(config, state, read).catch(() => {
      state.failed = new Set(state.chats.map((chat) => chat.key));
    });
  if (config.semanticSearch) {
    forgetSemanticChats(
      config,
      chats.filter((chat) => chat.archived).map((chat) => chat.key),
    );
    scheduleSemanticIndex(config, state.chats, read);
  }
}

/**
 * Reciprocal Rank Fusion: each list contributes 1 / (k + rank) per chat, so
 * literal and semantic rankings combine without comparing their raw scores.
 * The first list's excerpt wins; a chat found only by a later list is marked
 * semantic.
 */
export function fuseRankings(
  literal: { key: string; snippet: string }[],
  semantic: { key: string; snippet: string }[],
): SearchMatch[] {
  const matches = new Map<string, SearchMatch>();
  const scores = new Map<string, number>();
  for (const [list, isSemantic] of [
    [literal, false],
    [semantic, true],
  ] as const)
    list.forEach(({ key, snippet }, rank) => {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (RRF_K + rank + 1));
      if (!matches.has(key))
        matches.set(
          key,
          isSemantic ? { key, snippet, semantic: true } : { key, snippet },
        );
    });
  return [...matches.values()].sort(
    (a, b) => scores.get(b.key)! - scores.get(a.key)!,
  );
}

/**
 * Hybrid search: literal matches fused with the nearest chats in the
 * machine-local vector index when semantic search is configured. A missing
 * model or index leaves the literal results unchanged. Semantic hits that are
 * not ready within `waitMs` are reported as `querying` instead of delaying the
 * literal hits.
 */
export async function searchChats(
  config: CentralConfig,
  query: string,
  waitMs = SEMANTIC_WAIT_MS,
): Promise<SearchResults> {
  const literal = literalSearch(config, query);
  if (!config.semanticSearch || [...query.trim()].length < 3) return literal;
  const current = new Set(
    states.get(config.dataDir)?.chats.map((chat) => chat.key),
  );
  const deadline = new AbortController();
  const semantic = await Promise.race([
    semanticMatches(config, query, current, SEMANTIC_LIMIT).catch(() => []),
    delay(waitMs, undefined, { signal: deadline.signal }).catch(
      () => undefined,
    ),
  ]);
  deadline.abort();
  if (!semantic)
    return {
      ...literal,
      semantic: { ...semanticStatus(config), querying: true },
    };
  return {
    ...literal,
    matches: fuseRankings(literal.matches, semantic),
    semantic: semanticStatus(config),
  };
}

/** Literal substring search: FTS trigrams narrow long terms; short terms use bound instr predicates. */
function literalSearch(config: CentralConfig, query: string): SearchResults {
  const terms = searchTerms(query);
  const long = terms.filter((term) => [...term].length >= 3);
  const db = openIndex(config);
  try {
    const match = long
      .map((term) => `"${term.replaceAll('"', '""')}"`)
      .join(' AND ');
    const where = terms.map(() => 'instr(d.body, ?) > 0').join(' AND ');
    const rows =
      terms.length === 0
        ? []
        : db
            .prepare(
              `SELECT d.key, substr(d.body, max(1, instr(d.body, ?) - 65), 220) AS snippet FROM documents d ${long.length ? 'JOIN search ON search.rowid = d.rowid' : ''} WHERE ${long.length ? 'search MATCH ? AND ' : ''}${where}${long.length ? ' ORDER BY bm25(search)' : ''}`,
            )
            .all(terms[0]!, ...(long.length ? [match] : []), ...terms);
    const state = states.get(config.dataDir);
    const current = new Set(state?.chats.map((chat) => chat.key));
    return {
      matches: rows
        .filter((row) => current.has(String(row['key'])))
        .map((row) => ({
          key: String(row['key']),
          snippet: String(row['snippet']),
        })),
      total: state?.chats.length ?? 0,
      indexed: state?.indexed ?? 0,
      pending: state?.running ?? false,
      failed: state?.failed.size ?? 0,
    };
  } finally {
    db.close();
  }
}
