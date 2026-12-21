import { randomUUID } from 'node:crypto';
import { OrderRecord, type Order, type OrdersCommand } from '../shared/orders';
import type { CentralConfig } from './config';
import type { Chat } from '../types';
import { orderRows, putOrder, withOrderTransaction } from './orderStore';
import { registerForChats } from './orderReconcile';

type ReportCommand = Extract<OrdersCommand, { kind: 'report' }>;
type RegisterCommand = Extract<OrdersCommand, { kind: 'register' }>;
type StoreConfig = Pick<CentralConfig, 'orderRegisterDir'>;

/** Explicit report states map to register states. Evidence keeps its own verification level. */
const REPORTED_STATUS: Record<
  ReportCommand['orders'][number]['state'],
  Order['status']
> = {
  delivered: 'delivered',
  'in-progress': 'working',
  waiting: 'waiting',
  'not-started': 'new',
};

/** Closed orders resist progress reports. A full delivery can supersede an unpinned partial result. */
const SETTLED = new Set<Order['status']>([
  'delivered',
  'partial',
  'cancelled',
  'postponed',
]);

/** The chat a report comes from, matched on its key, native id or Claude CLI session id. */
export function reportingChat(
  chats: Chat[],
  reporter: string | undefined,
): Chat {
  const chat = reporter
    ? chats.find((chat) =>
        [chat.key, chat.nativeId, chat.cliSessionId].includes(reporter),
      )
    : undefined;
  if (!chat)
    throw new Error(
      'Rapporten kommer inte från en känd Claude- eller Codex-chatt. Kör skillen i den chatt som utför arbetet.',
    );
  return chat;
}

function sameText(a: string, b: string): boolean {
  const normal = (text: string) =>
    text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  return normal(a) === normal(b);
}

/** A full delivery replaces the legacy claim marker, including when that marker was pinned. */
function keepReportStatus(
  order: Order,
  state: ReportCommand['orders'][number]['state'],
): boolean {
  if (state === 'delivered' && order.status === 'claimed') return false;
  if (order.manualFields.includes('status')) return true;
  if (state === 'delivered' && order.status === 'partial') return false;
  return SETTLED.has(order.status);
}

/** Apply one report while preserving pinned fields and keeping new evidence at the reported level. */
function applyReport(
  current: Order,
  entry: ReportCommand['orders'][number],
  report: { now: number; label: string },
) {
  const keep = (field: string) =>
    field === 'status'
      ? keepReportStatus(current, entry.state)
      : current.manualFields.includes(field);
  const decision = entry.decision.trim();
  const remaining = [
    entry.remaining.trim(),
    decision && `Beslut som behövs: ${decision}`,
  ]
    .filter(Boolean)
    .join('\n');
  const evidence = new Set(current.evidence.map((item) => item.ref));
  const additions = [...new Set(entry.evidence)]
    .filter((ref) => !evidence.has(ref))
    .map((ref) => ({ label: report.label, ref, verification: 'reported' }));
  const next = OrderRecord.parse({
    ...current,
    status: keep('status') ? current.status : REPORTED_STATUS[entry.state],
    remaining: keep('remaining') ? current.remaining : remaining,
    assessment: keep('assessment')
      ? current.assessment
      : entry.summary.trim() || current.assessment,
    evidence: keep('evidence')
      ? current.evidence
      : [...current.evidence, ...additions],
    revision: current.revision + 1,
    updatedAtMs: report.now,
    checkedAtMs: report.now,
    progressAtMs: report.now,
    stateAtMs: Math.max(current.stateAtMs, report.now),
  });
  return {
    next,
    kept: ['status', 'remaining', 'assessment', 'evidence'].filter(keep),
  };
}

/**
 * Applies a chat's report to the orders it names, all of them or none.
 * A report sets progress, remaining work, the decision needed, a status summary and evidence.
 * Fields a human corrected keep their value, and a settled decision keeps its state.
 */
export function reportOrders(
  config: StoreConfig,
  command: ReportCommand,
  chats: Chat[],
) {
  const chat = reportingChat(chats, command.reporter);
  return withOrderTransaction(config, (db) => {
    const byId = new Map(orderRows(db).map((order) => [order.id, order]));
    // A report on a merged order belongs to the order it was merged into.
    const target = (id: string) => {
      let order = byId.get(id);
      while (order?.mergedInto) order = byId.get(order.mergedInto);
      return order;
    };
    const unknown = command.orders
      .filter((entry) => !target(entry.id))
      .map((entry) => entry.id);
    if (unknown.length)
      throw new Error(
        `Okända uppdrags-id: ${unknown.join(', ')}. Inget har ändrats.`,
      );
    const now = Date.now();
    const label = `Rapport från ${chat.title}, ${new Date(now).toLocaleString('sv-SE')}`;
    return command.orders.map((entry) => {
      const current = target(entry.id)!;
      const { next, kept } = applyReport(current, entry, { now, label });
      putOrder(db, next);
      byId.set(next.id, next);
      return {
        id: next.id,
        title: next.title,
        status: { before: current.status, after: next.status },
        kept,
      };
    });
  });
}

/**
 * Registers an order a human gave the reporting chat, owned by that chat and placed in the register
 * whose imported orders it is responsible for. The same request from the same chat returns the order
 * already registered, so a retry never adds a duplicate.
 */
export function registerOrder(
  config: StoreConfig,
  command: RegisterCommand,
  chats: Chat[],
) {
  const chat = reportingChat(chats, command.reporter);
  return withOrderTransaction(config, (db) => {
    const orders = orderRows(db);
    const existing = orders.find(
      (order) =>
        !order.mergedInto &&
        order.owners.includes(chat.key) &&
        sameText(order.request, command.order.request),
    );
    if (existing)
      return {
        id: existing.id,
        title: existing.title,
        register: existing.register,
        existing: true,
      };
    const now = Date.now();
    const order = OrderRecord.parse({
      ...command.order,
      project: command.order.project || chat.project,
      owners: [chat.key],
      status: 'new',
      id: randomUUID(),
      revision: 1,
      requestedAtMs: now,
      progressAtMs: now,
      checkedAtMs: now,
      updatedAtMs: now,
      stateAtMs: now,
      sourceKeys: [],
      // The chat registered it on the human's behalf; the human reviews it in Beställningar.
      reviewRequired: true,
      register: registerForChats(orders, [chat.key]),
    });
    putOrder(db, order);
    return {
      id: order.id,
      title: order.title,
      register: order.register,
      existing: false,
    };
  });
}
