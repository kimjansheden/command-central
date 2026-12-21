import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Order, OrderOriginal, OrderRegister } from '../shared/orders';
import { importKey } from './orderImport';
import { orderSources, readOrderMeta } from './orderStore';

const ImportReference = z.object({
  namespace: z.string(),
  row: z
    .object({ id: z.string(), source_ids: z.array(z.string()).optional() })
    .passthrough(),
  inventoryKey: z.string(),
  importedAtMs: z.number(),
});
const OriginalInventory = z.object({
  inventory: z.object({
    requirements: z
      .array(z.object({ id: z.string() }).passthrough())
      .optional(),
    orders: z.array(z.object({ id: z.string() }).passthrough()).optional(),
  }),
  checkedAt: z.string().optional(),
  sources: z.unknown(),
});
const OriginalSources = z.object({
  sources: z.array(z.object({ id: z.string() }).passthrough()),
});

/** Resolves selected orders only; a handoff never includes another owner's rows from the same inventory. */
export function orderProvenance(db: DatabaseSync, orders: Order[]) {
  const keys = new Set(orders.flatMap((order) => order.sourceKeys));
  const imports = [...keys]
    .filter((key) => key.startsWith('import:'))
    .map((key) => {
      const reference = ImportReference.parse(readOrderMeta(db, key));
      const original = OriginalInventory.parse(
        readOrderMeta(db, reference.inventoryKey),
      );
      const sources = OriginalSources.safeParse(original.sources);
      return {
        namespace: reference.namespace,
        importedAtMs: reference.importedAtMs,
        checkedAt: original.checkedAt,
        row:
          (
            original.inventory.orders ??
            original.inventory.requirements ??
            []
          ).find((row) => row.id === reference.row.id) ?? reference.row,
        sources: sources.success
          ? sources.data.sources.filter((source) =>
              reference.row.source_ids?.includes(source.id),
            )
          : [],
      };
    });
  return {
    sources: orderSources(db, [...keys]),
    imports,
  };
}

/** A source field as display text; other value types are left out. */
function sourceText(source: Record<string, unknown>, field: string): string {
  const value = source[field];
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

const EXCERPT = 2000;

/** The original messages of a register's latest import, oldest first, each with the orders citing it. */
export function registerOriginals(
  db: DatabaseSync,
  register: OrderRegister,
  orders: Order[],
): OrderOriginal[] {
  const original = OriginalInventory.safeParse(
    register.inventoryKey ? readOrderMeta(db, register.inventoryKey) : null,
  );
  const sources = OriginalSources.safeParse(original.data?.sources);
  if (!original.success || !sources.success) return [];
  const rows =
    original.data.inventory.orders ??
    original.data.inventory.requirements ??
    [];
  const orderByKey = new Map(
    orders
      .filter((order) => !order.mergedInto)
      .flatMap((order) => order.sourceKeys.map((key) => [key, order.id])),
  );
  const citing = (id: string) => [
    ...new Set(
      rows
        .filter(
          (row) =>
            Array.isArray(row['source_ids']) && row['source_ids'].includes(id),
        )
        .map((row) => orderByKey.get(importKey(register.name, row.id)))
        .filter((orderId) => orderId !== undefined),
    ),
  ];
  return sources.data.sources
    .map((source) => {
      const text = sourceText(source, 'text');
      return {
        register: register.name,
        id: source.id,
        atMs: Date.parse(sourceText(source, 'timestamp')) || null,
        title: sourceText(source, 'title') || sourceText(source, 'thread'),
        provider: sourceText(source, 'provider'),
        line: sourceText(source, 'line'),
        provenance: sourceText(source, 'provenance'),
        thread: sourceText(source, 'thread'),
        // The Windows long-path prefix is a read detail, not part of the file's name.
        path: sourceText(source, 'path').replace(/^\\\\\?\\/u, ''),
        sha256: sourceText(source, 'source_file_sha256'),
        text: text.slice(0, EXCERPT),
        truncated: text.length > EXCERPT,
        orderIds: citing(source.id),
      };
    })
    .sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
}
