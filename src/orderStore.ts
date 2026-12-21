import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import {
  OrderDraft,
  deliveryProgress,
  OrderRecord,
  OrderSettings,
  SourceMessage,
  ScanCursor,
  ReminderReceipt,
  OrderRegisterInfo,
  type Order,
  type OrderRegister,
  type OrderSource,
  type OrderCursor,
  type OrderReminder,
} from '../shared/orders';
import type { CentralConfig } from './config';

type StoreConfig = Pick<CentralConfig, 'orderRegisterDir'>;

/** The register lives in its configured existing folder; opening it never recreates a lost folder. */
export function withOrders<T>(
  config: StoreConfig,
  operation: (db: DatabaseSync) => T,
): T {
  if (!statSync(config.orderRegisterDir).isDirectory())
    throw new Error('Order register folder unavailable');
  const db = new DatabaseSync(
    path.join(config.orderRegisterDir, 'orders.sqlite'),
  );
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (key TEXT PRIMARY KEY, body TEXT NOT NULL, fingerprint TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS sources_chat_time ON sources(json_extract(body, '$.chatKey'), json_extract(body, '$.atMs') DESC);
      CREATE TABLE IF NOT EXISTS cursors (key TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reminders (key TEXT PRIMARY KEY, body TEXT NOT NULL);`);
    return operation(db);
  } finally {
    db.close();
  }
}

/** Synchronous register mutations share one rollback contract; no transaction survives the callback. */
export function withOrderTransaction<T>(
  config: StoreConfig,
  operation: (db: DatabaseSync) => T,
): T {
  return withOrders(config, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

export function orderRows(db: DatabaseSync): Order[] {
  return db
    .prepare('SELECT body FROM orders')
    .all()
    .map((row) => OrderRecord.parse(JSON.parse(String(row['body']))));
}

export function putOrder(db: DatabaseSync, order: Order): void {
  db.prepare(
    'INSERT INTO orders VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
  ).run(order.id, JSON.stringify(OrderRecord.parse(order)));
}

/** Keyed reads keep unrelated transcript history out of UI responses and reminder files. */
export function orderSources(db: DatabaseSync, keys?: string[]): OrderSource[] {
  const query = db.prepare('SELECT body FROM sources WHERE key=?');
  const rows = keys
    ? keys.flatMap((key) => {
        const row = query.get(key);
        return row ? [row] : [];
      })
    : db.prepare('SELECT body FROM sources').all();
  return rows.map((row) =>
    SourceMessage.parse(JSON.parse(String(row['body']))),
  );
}

/** The scanner reads only one chat's latest four messages through the native JSON expression index. */
export function recentOrderSources(
  db: DatabaseSync,
  chatKey: string,
): OrderSource[] {
  return db
    .prepare(
      "SELECT body FROM sources WHERE json_extract(body, '$.chatKey')=? ORDER BY json_extract(body, '$.atMs') DESC LIMIT 4",
    )
    .all(chatKey)
    .map((row) => SourceMessage.parse(JSON.parse(String(row['body']))))
    .reverse();
}

export function orderCursors(db: DatabaseSync): Map<string, OrderCursor> {
  return new Map(
    db
      .prepare('SELECT key, body FROM cursors')
      .all()
      .map((row) => [
        String(row['key']),
        ScanCursor.parse(JSON.parse(String(row['body']))),
      ]),
  );
}

export function putCursor(
  db: DatabaseSync,
  key: string,
  cursor: OrderCursor,
): void {
  db.prepare(
    'INSERT INTO cursors VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body=excluded.body',
  ).run(key, JSON.stringify(cursor));
}

export function readOrderMeta(db: DatabaseSync, key: string): unknown {
  const row = db.prepare('SELECT body FROM meta WHERE key=?').get(key);
  return row ? JSON.parse(String(row['body'])) : undefined;
}

export function putOrderMeta(
  db: DatabaseSync,
  key: string,
  value: unknown,
): void {
  db.prepare(
    'INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body=excluded.body',
  ).run(key, JSON.stringify(value));
}

/** The imported registers, newest import first; each is a report of its own. */
export function orderRegisters(db: DatabaseSync): OrderRegister[] {
  return db
    .prepare("SELECT body FROM meta WHERE key LIKE 'register:%'")
    .all()
    .map((row) => OrderRegisterInfo.parse(JSON.parse(String(row['body']))))
    .sort((a, b) => b.importedAtMs - a.importedAtMs);
}

export function orderSettings(config: StoreConfig) {
  return withOrders(config, (db) =>
    OrderSettings.parse(readOrderMeta(db, 'settings') ?? {}),
  );
}

export function reminderRows(db: DatabaseSync): OrderReminder[] {
  return db
    .prepare('SELECT body FROM reminders ORDER BY rowid DESC LIMIT 100')
    .all()
    .map((row) => ReminderReceipt.parse(JSON.parse(String(row['body']))));
}

export function reminderRow(
  db: DatabaseSync,
  id: string,
): OrderReminder | null {
  const row = db.prepare('SELECT body FROM reminders WHERE key=?').get(id);
  return row ? ReminderReceipt.parse(JSON.parse(String(row['body']))) : null;
}

export function putReminder(db: DatabaseSync, receipt: OrderReminder): void {
  db.prepare(
    'INSERT INTO reminders VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body=excluded.body',
  ).run(receipt.id, JSON.stringify(ReminderReceipt.parse(receipt)));
}

/** An optimistic revision protects a human edit from a stale browser or classifier result. */
export function saveManualOrder(
  config: StoreConfig,
  input: { id?: string; revision?: number; patch: Record<string, unknown> },
): Order {
  return withOrderTransaction(config, (db) => {
    const previous = orderRows(db).find((order) => order.id === input.id);
    if (input.id && (!previous || previous.revision !== input.revision))
      throw new Error('Beställningen har ändrats. Läs om innan du sparar.');
    const now = Date.now();
    const defaults = OrderDraft.parse({ title: '_', request: '_' });
    const pinnedFields = Object.entries(input.patch)
      .filter(
        ([key, value]) =>
          previous ||
          ['title', 'request'].includes(key) ||
          JSON.stringify(value) !==
            JSON.stringify(defaults[key as keyof typeof defaults]),
      )
      .map(([key]) => key);
    const next = OrderRecord.parse({
      requestedAtMs: now,
      sourceKeys: [],
      confidence: 1,
      ...previous,
      ...input.patch,
      humanAtMs: now,
      id: previous?.id ?? randomUUID(),
      revision: (previous?.revision ?? 0) + 1,
      updatedAtMs: now,
      stateAtMs: [
        'request',
        'criteria',
        'requirements',
        'status',
        'remaining',
        'owners',
        'project',
      ].some((key) => key in input.patch)
        ? now
        : (previous?.stateAtMs ?? 0),
      progressAtMs: deliveryProgress(previous, input.patch)
        ? now
        : previous!.progressAtMs,
      checkedAtMs: now,
      reviewRequired: false,
      manualFields: [
        ...new Set([...(previous?.manualFields ?? []), ...pinnedFields]),
      ],
    });
    putOrder(db, next);
    return next;
  });
}

/** A merge preserves both histories and redirects rather than deletes the superseded records. */
export function mergeOrders(
  config: StoreConfig,
  ids: string[],
  targetId: string,
): void {
  withOrderTransaction(config, (db) => {
    const selected = orderRows(db).filter((order) => ids.includes(order.id));
    const target = selected.find((order) => order.id === targetId);
    if (
      !target ||
      selected.length !== new Set(ids).size ||
      selected.some((order) => order.mergedInto)
    )
      throw new Error('Ogiltigt urval för sammanslagning');
    const now = Date.now();
    putOrder(db, {
      ...target,
      requirements: [
        ...new Set(
          selected.flatMap((order) => [order.request, ...order.requirements]),
        ),
      ],
      sourceKeys: [...new Set(selected.flatMap((order) => order.sourceKeys))],
      owners: [...new Set(selected.flatMap((order) => order.owners))],
      evidence: selected.flatMap((order) => order.evidence),
      revision: target.revision + 1,
      updatedAtMs: now,
      manualFields: [
        ...new Set([...target.manualFields, 'requirements', 'owners']),
      ],
    });
    for (const order of selected.filter((order) => order.id !== targetId))
      putOrder(db, {
        ...order,
        mergedInto: targetId,
        revision: order.revision + 1,
        updatedAtMs: now,
      });
  });
}
