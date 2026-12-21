import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CentralConfig } from './config';
import type { Chat } from '../types';
import {
  CoverageBlock,
  OrderRecord,
  OrderRegisterInfo,
  OrderStatus,
  type Order,
} from '../shared/orders';
import {
  withOrderTransaction,
  orderRows,
  putOrder,
  putOrderMeta,
  readOrderMeta,
} from './orderStore';

const ImportedRow = z.object({
  id: z.string(),
  title: z.string(),
  request: z.string().optional(),
  intent: z.string().optional(),
  project: z.string().optional(),
  group: z.string().optional(),
  owners: z.array(z.string()).optional(),
  owner: z.object({ id: z.string(), title: z.string().optional() }).optional(),
  status: z.string().optional(),
  level: z.string().optional(),
  result: z.string().optional(),
  remaining: z.string().optional(),
  criteria: z.string().optional(),
  acceptance: z.string().optional(),
  evidence: z.unknown().optional(),
  source_ids: z.array(z.string()).optional(),
  status_checked_at: z.string().optional(),
  /** Command Central's id of an order found in a chat, which this row takes over instead of adding a duplicate. */
  order_id: z.uuid().optional(),
});
const Inventory = z.object({
  title: z.string().max(200).optional(),
  period: z.string().max(200).optional(),
  checked_at: z.string().optional(),
  coverage: z.array(CoverageBlock).max(50).optional(),
  requirements: z.array(ImportedRow).max(2000).optional(),
  orders: z.array(ImportedRow).max(2000).optional(),
});
const SourceInventory = z.object({
  sources: z.array(
    z.object({ id: z.string(), timestamp: z.string().nullish() }).passthrough(),
  ),
});

/**
 * A register's own verdict is the order's evidence state: delivered, a
 * verified partial scope, incomplete or planned for later. Unclear verdicts
 * never count as delivered.
 */
function importedStatus(value: string | undefined): Order['status'] {
  const valid = OrderStatus.safeParse(value);
  if (valid.success) return valid.data;
  const verdict = value ?? '';
  if (/senare|postpon|planerad/iu.test(verdict)) return 'postponed';
  if (/delomfång|partial/iu.test(verdict)) return 'partial';
  if (/ofullständig|incomplete|remaining/iu.test(verdict)) return 'working';
  if (/levererat|delivered/iu.test(verdict)) return 'delivered';
  return 'claimed';
}

/** The fields the register's assessment determines: verdict, area, assessed state and next step. */
function importedAssessment(row: z.infer<typeof ImportedRow>) {
  const status = importedStatus(row.status);
  return {
    status,
    group: (row.group ?? '').slice(0, 200),
    assessment: (row.result ?? row.level ?? '').slice(0, 10000),
    remaining: (row.remaining ?? '').slice(0, 10000),
    reviewRequired: status !== 'delivered',
  };
}

/** The fields that differ from the stored order; manually corrected fields stay as corrected. */
function changedFields(
  prior: Order,
  patch: Partial<Order>,
): Partial<Order> | null {
  const changed = Object.fromEntries(
    Object.entries(patch).filter(
      ([field, value]) =>
        !prior.manualFields.includes(field) &&
        JSON.stringify(prior[field as keyof Order]) !== JSON.stringify(value),
    ),
  );
  return Object.keys(changed).length ? changed : null;
}

/** Whether an order came from a register import; only these say which chats a register's work belongs to. */
export function importedOrder(order: Order): boolean {
  return order.sourceKeys.some((key) => key.startsWith('import:'));
}

/** An order found in a chat that a row takes over by its id; an imported order belongs to its own row. */
function adoptedOrder(
  orders: Order[],
  id: string | undefined,
): Order | undefined {
  return orders.find(
    (order) => order.id === id && !order.mergedInto && !importedOrder(order),
  );
}

/** The stable source key of an imported row: its register name and its own id. */
export function importKey(namespace: string, rowId: string): string {
  return `import:${createHash('sha256')
    .update(JSON.stringify([namespace, rowId]))
    .digest('hex')}`;
}

/** Original source timestamps establish order date; the report timestamp is only its assessment date. */
export function importedRequestTime(
  row: z.infer<typeof ImportedRow>,
  sources: unknown,
): number {
  const parsed = SourceInventory.safeParse(sources);
  if (!parsed.success) return 0;
  const times = parsed.data.sources
    .filter((source) => row.source_ids?.includes(source.id))
    .map((source) => Date.parse(source.timestamp ?? ''))
    .filter(Number.isFinite);
  return times.length ? Math.min(...times) : 0;
}

/** Only unambiguous native aliases can resolve an imported assignment. */
function importedMetadata(row: z.infer<typeof ImportedRow>, chats: Chat[]) {
  const ids = row.owners ?? (row.owner ? [row.owner.id] : []);
  const resolved = ids.map((id) => {
    const matches = chats.filter((chat) =>
      [chat.key, chat.nativeId, chat.cliSessionId].includes(id),
    );
    return matches.length === 1 ? matches[0] : undefined;
  });
  const projects = [
    ...new Set(resolved.map((chat) => chat?.project).filter(Boolean)),
  ];
  return {
    owners: ids.map((id, index) => resolved[index]?.key ?? id),
    project:
      row.project ??
      (projects.length === 1 ? projects[0] : undefined) ??
      row.group ??
      '',
  };
}

function importedDraft(
  row: z.infer<typeof ImportedRow>,
  key: string,
  chats: Chat[],
) {
  return {
    title: `${row.id} · ${row.title}`,
    request: row.request ?? row.intent ?? row.title,
    ...importedMetadata(row, chats),
    ...importedAssessment(row),
    criteria: row.criteria ?? row.acceptance ?? '',
    evidence: importedEvidence(row, key),
  };
}

/** Original evidence strings remain reported references, independent of the imported status label. */
function importedEvidence(row: z.infer<typeof ImportedRow>, key: string) {
  return [
    {
      label: `Importerad bedömning: ${row.status ?? 'okänd'} · ${row.status_checked_at ?? 'se importunderlaget'}`,
      ref: key,
      verification: 'reported' as const,
    },
    ...(row.evidence
      ? [
          {
            label:
              'Importerade bevisreferenser (originalet finns i importunderlaget)',
            ref: JSON.stringify(row.evidence).slice(0, 4000),
            verification: 'reported' as const,
          },
        ]
      : []),
  ];
}

/** Imports a dated register without reinterpreting its verified labels as live delivery proof. */
export function importOrders(
  config: CentralConfig,
  input: {
    namespace: string;
    inventory: unknown;
    sources?: unknown;
    /** The report heading; kept from an earlier import when omitted. */
    title?: string;
  },
  chats: Chat[] = [],
): number {
  const inventory = Inventory.parse(input.inventory);
  const rows = inventory.orders ?? inventory.requirements;
  if (!rows?.length)
    throw new Error('JSON behöver innehålla orders[] eller requirements[].');
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error(
      'Importregistret innehåller dubbla id:n. Varje ursprungligt id måste vara unikt.',
    );
  const inventoryKey = `inventory:${input.namespace}:${createHash('sha256')
    .update(JSON.stringify([input.inventory, input.sources]))
    .digest('hex')}`;
  return withOrderTransaction(config, (db) => {
    const existing = orderRows(db);
    for (const row of rows) {
      const key = importKey(input.namespace, row.id);
      const prior =
        existing.find((order) => order.sourceKeys.includes(key)) ??
        adoptedOrder(existing, row.order_id);
      const baseline = prior ?? {
        id: randomUUID(),
        revision: 0,
        sourceKeys: [],
        manualFields: [],
      };
      const atMs =
        Date.parse(row.status_checked_at ?? inventory.checked_at ?? '') || 0;
      // The register's verdict sets the evidence state, also after newer
      // automatic observations; assignment follows only the same assessment.
      if (prior && prior.stateAtMs >= atMs) {
        const adopted = !prior.sourceKeys.includes(key);
        const changed = changedFields(prior, {
          register: input.namespace,
          ...(prior.stateAtMs === atMs ? importedMetadata(row, chats) : {}),
          ...importedAssessment(row),
        });
        if (changed || adopted)
          putOrder(
            db,
            OrderRecord.parse({
              ...prior,
              ...changed,
              sourceKeys: [...new Set([...prior.sourceKeys, key])],
              revision: prior.revision + 1,
              updatedAtMs: Date.now(),
            }),
          );
        if (adopted)
          putOrderMeta(db, key, {
            namespace: input.namespace,
            row,
            inventoryKey,
            importedAtMs: Date.now(),
          });
        continue;
      }
      const patch = importedDraft(row, key, chats);
      for (const field of baseline.manualFields)
        delete patch[field as keyof typeof patch];
      const now = Date.now();
      const order = OrderRecord.parse({
        requestedAtMs: importedRequestTime(row, input.sources),
        progressAtMs: atMs,
        ...prior,
        ...patch,
        register: input.namespace,
        id: baseline.id,
        revision: baseline.revision + 1,
        updatedAtMs: now,
        checkedAtMs: atMs,
        stateAtMs: atMs,
        humanAtMs: atMs,
        sourceKeys: [...new Set([...baseline.sourceKeys, key])],
      });
      putOrder(db, order);
      putOrderMeta(db, key, {
        namespace: input.namespace,
        row,
        inventoryKey,
        importedAtMs: now,
      });
    }
    const registerKey = `register:${input.namespace}`;
    // Heading and coverage notes are kept for a later import that omits them.
    const previous = OrderRegisterInfo.safeParse(
      readOrderMeta(db, registerKey),
    ).data;
    putOrderMeta(db, registerKey, {
      name: input.namespace,
      title: input.title ?? inventory.title ?? previous?.title ?? '',
      period: inventory.period ?? previous?.period ?? '',
      checkedAt: inventory.checked_at ?? '',
      importedAtMs: Date.now(),
      coverage: inventory.coverage ?? previous?.coverage ?? [],
      inventoryKey,
    });
    putOrderMeta(db, inventoryKey, {
      inventory: input.inventory,
      checkedAt: inventory.checked_at,
      sources: input.sources ?? null,
    });
    return rows.length;
  });
}
