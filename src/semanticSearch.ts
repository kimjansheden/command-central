import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { Chat } from '../types';
import type { CentralConfig } from './config';
import { conversationMessages, type ReadPage } from './conversationText';
import { normalizeSearch, searchTerms } from '../shared/search';
import { CHUNK_VERSION, chunkMessages } from './semanticChunks';
import { EMBEDDING_MODEL, idleReleased, type Embed } from './textEmbedder';
import { startEmbeddingProcess } from './embeddingProcess';

export type SemanticStatus = {
  total: number;
  indexed: number;
  pending: boolean;
  failed: number;
  unavailable: boolean;
};
export type SemanticMatch = { key: string; snippet: string; score: number };
/** Bulk indexing and interactive queries use separate embedders. */
export type Embedders = { index: Embed; query: Embed };

/** One chat's chunk vectors, int8-quantized with a per-chunk scale. */
type ChatVectors = { ids: number[]; scales: Float32Array; vectors: Int8Array };
type IndexState = {
  chats: Chat[];
  running: boolean;
  dirty: boolean;
  failed: Set<string>;
  indexed: number;
  unavailable: boolean;
  memory?: Map<string, ChatVectors>;
  /** Finished and in-flight query vectors. */
  queries: Map<string, Promise<Float32Array | undefined>>;
};

/**
 * A chat is embedded once it has been quiet this long, so an active
 * conversation costs one update when it settles rather than one per snapshot.
 */
export const SETTLE_MS = 3 * 60_000;
/** Small bulk batches bound how long a query waits behind a running batch. */
const BATCH = 2;
const SNIPPET_CHARS = 220;

/** Starts at the first query word the chunk contains, as literal excerpts do; otherwise at its start. */
function excerpt(text: string, query: string): string {
  const normalized = normalizeSearch(text);
  const hits = searchTerms(query)
    .map((term) => normalized.indexOf(term))
    .filter((index) => index >= 0);
  const start = hits.length ? Math.max(0, Math.min(...hits) - 65) : 0;
  return text.slice(start, start + SNIPPET_CHARS);
}
const QUERY_CACHE = 32;
const INDEX_THREADS = 2;
const states = new Map<string, IndexState>();
const embedders = new Map<string, Embedders>();

/**
 * The machine's own application data area, never the configured data
 * directory, which may be synchronized between machines. Vectors are derived
 * data that every machine rebuilds from its own conversation stores.
 */
export function semanticRoot(config: CentralConfig): string {
  if (config.semanticSearch?.indexDir) return config.semanticSearch.indexDir;
  return process.platform === 'win32'
    ? path.join(
        process.env['LOCALAPPDATA'] ?? path.join(os.homedir(), 'AppData/Local'),
        'CommandCentral',
      )
    : path.join(
        process.env['XDG_CACHE_HOME'] ?? path.join(os.homedir(), '.cache'),
        'command-central',
      );
}

/** One index per data directory, so separate configurations never share vectors. */
export function semanticIndexFile(config: CentralConfig): string {
  const id = createHash('sha256')
    .update(path.resolve(config.dataDir).toLowerCase())
    .digest('hex')
    .slice(0, 16);
  return path.join(semanticRoot(config), 'semantic', `index-${id}.sqlite`);
}

/**
 * Indexing and queries share one worker process and one model instance, so
 * the server never holds the model and peak memory is a single copy. The
 * worker serves queries first and is raised from idle to below-normal
 * priority only while a query waits. It exits three minutes after its last
 * request; nothing stays resident between uses.
 */
function defaultEmbedders(config: CentralConfig): Embedders {
  const models = path.join(semanticRoot(config), 'models');
  let pair = embedders.get(models);
  if (!pair) {
    const threads = config.semanticSearch?.threads ?? INDEX_THREADS;
    const shared = idleReleased(
      () => startEmbeddingProcess(models, threads),
      3 * 60_000,
    );
    pair = {
      index: (texts) => shared(texts),
      query: (texts) => shared(texts, true),
    };
    embedders.set(models, pair);
  }
  return pair;
}

function openIndex(config: CentralConfig): DatabaseSync {
  const file = semanticIndexFile(config);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS chats (key TEXT PRIMARY KEY, signature TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, key TEXT NOT NULL, hash TEXT NOT NULL, text TEXT NOT NULL, scale REAL NOT NULL, vector BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS chunks_key ON chunks(key, hash);
    CREATE INDEX IF NOT EXISTS chunks_hash ON chunks(hash);
  `);
  return db;
}

const signature = (chat: Chat) =>
  JSON.stringify([
    EMBEDDING_MODEL.id,
    EMBEDDING_MODEL.revision,
    CHUNK_VERSION,
    chat.touchedAtMs,
  ]);

const chunkHash = (text: string) =>
  createHash('sha256')
    .update(`${EMBEDDING_MODEL.revision}\0${CHUNK_VERSION}\0${text}`)
    .digest('hex');

/** Symmetric int8 quantization keeps cosine ranking while using a quarter of the memory. */
export function quantize(vector: Float32Array): {
  scale: number;
  values: Int8Array;
} {
  let max = 0;
  for (const value of vector) max = Math.max(max, Math.abs(value));
  const scale = max / 127 || 1;
  return {
    scale,
    values: Int8Array.from(vector, (value) => Math.round(value / scale)),
  };
}

function packVectors(rows: Record<string, unknown>[]): ChatVectors {
  const width = EMBEDDING_MODEL.dimensions;
  const vectors = new Int8Array(rows.length * width);
  rows.forEach((row, index) => {
    const bytes = row['vector'] as Uint8Array;
    vectors.set(
      new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      index * width,
    );
  });
  return {
    ids: rows.map((row) => Number(row['id'])),
    scales: Float32Array.from(rows, (row) => Number(row['scale'])),
    vectors,
  };
}

/** Loads all vectors once; indexing then keeps the in-memory copy current per chat. */
function loadMemory(
  config: CentralConfig,
  state: IndexState,
): Map<string, ChatVectors> {
  if (state.memory) return state.memory;
  const db = openIndex(config);
  try {
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const row of db
      .prepare('SELECT key, id, scale, vector FROM chunks ORDER BY key, id')
      .iterate()) {
      const key = String(row['key']);
      const list = grouped.get(key) ?? [];
      list.push(row);
      grouped.set(key, list);
    }
    state.memory = new Map(
      [...grouped].map(([key, rows]) => [key, packVectors(rows)]),
    );
    return state.memory;
  } finally {
    db.close();
  }
}

/** Runs `write` in one transaction on a short-lived connection. */
function inTransaction(
  config: CentralConfig,
  write: (db: DatabaseSync) => void,
): void {
  const db = openIndex(config);
  try {
    db.exec('BEGIN');
    write(db);
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    db.close();
  }
}

/**
 * Embeds only chunks this chat has not stored yet and writes the difference:
 * removed chunks are deleted, new ones inserted and unchanged rows untouched.
 * Appending messages therefore costs the last chunk or two, not the chat.
 * A chunk already embedded for another chat, such as shared history in a
 * forked conversation, reuses that vector. New chunks are batched by length
 * to minimize padding, and each batch is committed at once, so an interrupted
 * run resumes where it stopped; the chat signature is recorded last.
 */
async function indexChat(
  config: CentralConfig,
  state: IndexState,
  chat: Chat,
  messages: string[],
  embed: Embed,
): Promise<void> {
  const chunks = new Map(
    chunkMessages(messages).map((text) => [chunkHash(text), text]),
  );
  const stored = new Set<string>();
  const reusable = new Map<string, { scale: number; vector: Uint8Array }>();
  const db = openIndex(config);
  try {
    for (const row of db
      .prepare('SELECT hash FROM chunks WHERE key = ?')
      .all(chat.key))
      stored.add(String(row['hash']));
    const shared = db.prepare(
      'SELECT scale, vector FROM chunks WHERE hash = ? LIMIT 1',
    );
    for (const hash of chunks.keys()) {
      if (stored.has(hash)) continue;
      const row = shared.get(hash);
      if (row)
        reusable.set(hash, {
          scale: Number(row['scale']),
          vector: row['vector'] as Uint8Array,
        });
    }
  } finally {
    db.close();
  }
  const removed = [...stored].filter((hash) => !chunks.has(hash));
  const missing = [...chunks.keys()]
    .filter((hash) => !stored.has(hash) && !reusable.has(hash))
    .sort((a, b) => chunks.get(a)!.length - chunks.get(b)!.length);
  const insert = (
    write: DatabaseSync,
    rows: { hash: string; scale: number; vector: Uint8Array }[],
  ) => {
    const statement = write.prepare(
      'INSERT INTO chunks(key, hash, text, scale, vector) VALUES (?, ?, ?, ?, ?)',
    );
    for (const { hash, scale, vector } of rows)
      statement.run(chat.key, hash, chunks.get(hash)!, scale, vector);
  };
  inTransaction(config, (write) => {
    const remove = write.prepare(
      'DELETE FROM chunks WHERE key = ? AND hash = ?',
    );
    for (const hash of removed) remove.run(chat.key, hash);
    insert(
      write,
      [...reusable].map(([hash, value]) => ({ hash, ...value })),
    );
  });
  for (let start = 0; start < missing.length; start += BATCH) {
    const batch = missing.slice(start, start + BATCH);
    const vectors = await embed(batch.map((hash) => chunks.get(hash)!));
    inTransaction(config, (write) =>
      insert(
        write,
        batch.map((hash, index) => {
          const { scale, values } = quantize(vectors[index]!);
          return { hash, scale, vector: new Uint8Array(values.buffer) };
        }),
      ),
    );
  }
  inTransaction(config, (write) => {
    write
      .prepare(
        'INSERT INTO chats(key, signature) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET signature=excluded.signature',
      )
      .run(chat.key, signature(chat));
    if (state.memory && (removed.length || missing.length || reusable.size))
      state.memory.set(
        chat.key,
        packVectors(
          write
            .prepare(
              'SELECT id, scale, vector FROM chunks WHERE key = ? ORDER BY id',
            )
            .all(chat.key),
        ),
      );
  });
}

/** Newest settled chats first, so recent work becomes searchable before older chats. */
async function updateIndex(
  config: CentralConfig,
  state: IndexState,
  read: ReadPage,
  embed: Embed,
  now: () => number,
): Promise<void> {
  state.running = true;
  try {
    do {
      state.dirty = false;
      state.failed.clear();
      const db = openIndex(config);
      const saved = new Map(
        db
          .prepare('SELECT key, signature FROM chats')
          .all()
          .map((row) => [String(row['key']), String(row['signature'])]),
      );
      db.close();
      const current = (chat: Chat) => saved.get(chat.key) === signature(chat);
      state.indexed = state.chats.filter(current).length;
      const queue = state.chats
        .filter(
          (chat) => !current(chat) && now() - chat.touchedAtMs >= SETTLE_MS,
        )
        .sort((a, b) => b.touchedAtMs - a.touchedAtMs);
      for (const chat of queue) {
        if (state.dirty) break;
        let messages: string[];
        try {
          messages = await conversationMessages(chat, read);
        } catch {
          state.failed.add(chat.key);
          continue;
        }
        // An embedding failure (no model, worker exit) ends the pass instead
        // of restarting the worker for every remaining chat.
        await indexChat(config, state, chat, messages, embed);
        state.indexed += 1;
        state.unavailable = false;
        await setImmediate();
      }
    } while (state.dirty);
  } catch {
    state.unavailable = true;
  } finally {
    state.running = false;
  }
}

function stateFor(config: CentralConfig): IndexState {
  const file = semanticIndexFile(config);
  let state = states.get(file);
  if (!state) {
    state = {
      chats: [],
      running: false,
      dirty: false,
      failed: new Set(),
      indexed: 0,
      unavailable: false,
      queries: new Map(),
    };
    states.set(file, state);
  }
  return state;
}

/**
 * Re-embeds settled chats whose activity changed since their vectors were
 * stored. A newer snapshot restarts the queue with the latest chat list;
 * without snapshots nothing runs. Reading and embedding never start a
 * provider turn.
 */
export function scheduleSemanticIndex(
  config: CentralConfig,
  chats: Chat[],
  read: ReadPage,
  embed: Embed = defaultEmbedders(config).index,
  now: () => number = Date.now,
): void {
  const state = stateFor(config);
  state.chats = chats;
  state.dirty = true;
  if (!state.running) void updateIndex(config, state, read, embed, now);
}

/** Drops the stored vectors of chats that left the list, such as archived ones. */
export function forgetSemanticChats(
  config: CentralConfig,
  keys: string[],
): void {
  if (!keys.length) return;
  const state = stateFor(config);
  inTransaction(config, (write) => {
    const chunks = write.prepare('DELETE FROM chunks WHERE key = ?');
    const chats = write.prepare('DELETE FROM chats WHERE key = ?');
    for (const key of keys) {
      const removed =
        Number(chunks.run(key).changes) + Number(chats.run(key).changes);
      if (removed) state.memory?.delete(key);
    }
  });
}

export function semanticStatus(config: CentralConfig): SemanticStatus {
  const state = stateFor(config);
  return {
    total: state.chats.length,
    indexed: state.indexed,
    pending: state.running,
    failed: state.failed.size,
    unavailable: state.unavailable,
  };
}

/**
 * Repeated and polled queries reuse their vector instead of running the model
 * again, also while the first computation is still running. A failed or empty
 * result is forgotten so a later query retries.
 */
function queryVector(
  state: IndexState,
  query: string,
  embed: Embed,
): Promise<Float32Array | undefined> {
  const cached = state.queries.get(query);
  if (cached) return cached;
  const vector = embed([query]).then(([first]) => first);
  state.queries.set(query, vector);
  const forget = () => {
    if (state.queries.get(query) === vector) state.queries.delete(query);
  };
  vector.then((value) => value ?? forget(), forget);
  if (state.queries.size > QUERY_CACHE)
    state.queries.delete(state.queries.keys().next().value!);
  return vector;
}

/**
 * Ranks the given chats by their best-matching chunk with a linear int8 scan.
 * Similarity has no reliable absolute threshold across queries or corpora, so
 * a chat qualifies only when its best score lies at least one standard
 * deviation above the mean over all candidate chats; at most `limit` of those
 * are returned, nearest first, for fusion with literal hits.
 */
export async function semanticMatches(
  config: CentralConfig,
  query: string,
  keys: Set<string>,
  limit: number,
  embed: Embed = defaultEmbedders(config).query,
): Promise<SemanticMatch[]> {
  const state = stateFor(config);
  const memory = loadMemory(config, state);
  if (!memory.size) return [];
  const vector = await queryVector(state, query.trim(), embed);
  if (!vector) return [];
  const width = EMBEDDING_MODEL.dimensions;
  const best: { key: string; id: number; score: number }[] = [];
  for (const [key, chat] of memory) {
    if (!keys.has(key)) continue;
    let top = { id: -1, score: -Infinity };
    for (let row = 0; row < chat.ids.length; row += 1) {
      let dot = 0;
      const offset = row * width;
      for (let index = 0; index < width; index += 1)
        dot += vector[index]! * chat.vectors[offset + index]!;
      const score = dot * chat.scales[row]!;
      if (score > top.score) top = { id: chat.ids[row]!, score };
    }
    if (top.id >= 0) best.push({ key, ...top });
  }
  const mean = best.reduce((sum, { score }) => sum + score, 0) / best.length;
  const spread = Math.sqrt(
    best.reduce((sum, { score }) => sum + (score - mean) ** 2, 0) / best.length,
  );
  best.sort((a, b) => b.score - a.score);
  const chosen = best
    .filter(({ score }) => score >= mean + spread - 1e-9)
    .slice(0, limit);
  if (!chosen.length) return [];
  const db = openIndex(config);
  try {
    const text = db.prepare('SELECT text FROM chunks WHERE id = ?');
    return chosen.map(({ key, id, score }) => ({
      key,
      score,
      snippet: excerpt(String(text.get(id)?.['text'] ?? ''), query),
    }));
  } finally {
    db.close();
  }
}
