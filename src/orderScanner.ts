import type { CentralConfig } from './config';
import { randomUUID } from 'node:crypto';
import type { OrderSource, OrderScan } from '../shared/orders';
import { SourceMessage } from '../shared/orders';
import type {
  ConversationItem,
  ConversationCursor,
  ConversationPage,
} from '../chat-core/shared/contracts';
import type { OrderCursor } from '../shared/orders';
import type { Chat } from '../types';
import { readCentralConversation } from './sources';
import { orderInventory } from './orderOwners';
import { classifyOrders, executeClassifier } from './orderClassifier';
import {
  assignChatRegisters,
  reconcileOrders,
  unprocessedSources,
} from './orderReconcile';
import {
  withOrders,
  withOrderTransaction,
  orderRows,
  recentOrderSources,
  orderCursors,
  putCursor,
  orderSettings,
  putOrderMeta,
  readOrderMeta,
} from './orderStore';

const running = new Map<string, Promise<void>>();
const controllers = new Map<string, AbortController>();
type ScanLease = { token: string; expiresAtMs: number; pid?: number };

export function scanLeaseAlive(lease: ScanLease | null | undefined): boolean {
  if (!lease || lease.expiresAtMs <= Date.now()) return false;
  if (!lease.pid) return true;
  try {
    process.kill(lease.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** A fallback full page resumes backfill; a genuine delta preserves the completed historical scan. */
export function nextScanCursor(
  page: ConversationPage,
  prior: OrderCursor | undefined,
  touchedAtMs: number,
): OrderCursor {
  const previous = prior ?? {
    before: null,
    after: null,
    complete: false,
    touchedAtMs: 0,
  };
  const older = !!scanReadCursor(prior, touchedAtMs).before;
  const complete = page.delta ? previous.complete : !page.before;
  return {
    before: complete ? null : page.delta ? previous.before : page.before,
    after: older ? previous.after : (page.after ?? previous.after),
    complete,
    checkedAtMs: Date.now(),
    touchedAtMs: older ? previous.touchedAtMs : touchedAtMs,
  };
}

export function scanReadCursor(
  prior: OrderCursor | undefined,
  touchedAtMs?: number,
): ConversationCursor {
  if (!prior) return {};
  if (
    prior.after &&
    touchedAtMs !== undefined &&
    touchedAtMs > prior.touchedAtMs
  )
    return { after: prior.after };
  if (!prior.complete) return prior.before ? { before: prior.before } : {};
  return prior.after ? { after: prior.after } : {};
}

function recordScanFailure(
  config: CentralConfig,
  chatKey: string,
  error: unknown,
): string {
  const message =
    error instanceof Error ? error.message : 'Källan kunde inte läsas';
  withOrders(config, (db) =>
    putCursor(db, chatKey, {
      before: null,
      after: null,
      complete: false,
      touchedAtMs: 0,
      ...orderCursors(db).get(chatKey),
      error: message,
      checkedAtMs: Date.now(),
    }),
  );
  return message;
}

/** A short SQLite lease prevents a second server process from classifying the same collection concurrently. */
function scanLease(
  config: CentralConfig,
  token: string,
  release = false,
): boolean {
  return withOrders(config, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = readOrderMeta(db, 'scan-lease') as
        ScanLease | null | undefined;
      if (
        current &&
        current.token !== token &&
        (release || scanLeaseAlive(current))
      ) {
        db.exec('ROLLBACK');
        return false;
      }
      putOrderMeta(
        db,
        'scan-lease',
        release
          ? null
          : { token, pid: process.pid, expiresAtMs: Date.now() + 300000 },
      );
      db.exec('COMMIT');
      return true;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

/**
 * Chats with a new human message go first, the most recently active first, since only a human orders;
 * then changed known chats. One slot is reserved for older history when the budget allows.
 */
export function pendingOrderChats(
  chats: Chat[],
  cursors: Map<string, OrderCursor>,
  limit: number,
  human: ReadonlySet<string> = new Set(),
): Chat[] {
  const pending = chats
    .filter(
      (chat) =>
        !cursors.get(chat.key)?.complete ||
        chat.touchedAtMs > (cursors.get(chat.key)?.touchedAtMs ?? 0),
    )
    .sort(
      (a, b) =>
        (cursors.get(a.key)?.checkedAtMs ?? 0) -
        (cursors.get(b.key)?.checkedAtMs ?? 0),
    );
  const changed = pending.filter((chat) => {
    const prior = cursors.get(chat.key);
    return prior?.after && chat.touchedAtMs > prior.touchedAtMs;
  });
  const unseen = pending
    .filter((chat) => !cursors.has(chat.key))
    .sort((a, b) => b.touchedAtMs - a.touchedAtMs);
  const history = pending.filter(
    (chat) => !changed.includes(chat) && !unseen.includes(chat),
  );
  const ordered = pending
    .filter((chat) => human.has(chat.key))
    .sort((a, b) => b.touchedAtMs - a.touchedAtMs);
  const unique = (list: Chat[]) =>
    list.filter((chat, index, all) => all.indexOf(chat) === index);
  const reserved = limit > 1 && history.length ? 1 : 0;
  const selected = unique([...ordered, ...changed, ...unseen]).slice(
    0,
    Math.max(0, limit - reserved),
  );
  return unique([...selected, ...history, ...changed, ...unseen]).slice(
    0,
    limit,
  );
}

/** How many of the most recently active unread chats each round reads ahead for a human message. */
const LOOKAHEAD = 30;
/** How many older pages a read goes back to close a gap. */
const GAP_PAGES = 20;

/**
 * Reads a chat's unread messages. When more has changed than one page holds, the reader returns the
 * latest page; older pages are then read back to the last read, so no message in between is skipped.
 * A closed gap reads as one change set, otherwise the rest of the gap is left to backfill.
 */
export async function readUnread(
  chat: Chat,
  prior: OrderCursor | undefined,
  read: (cursor: ConversationCursor) => Promise<ConversationPage>,
): Promise<ConversationPage> {
  const cursor = scanReadCursor(prior, chat.touchedAtMs);
  const latest = await read(cursor);
  if (!prior || !cursor.after || latest.delta || !latest.before) return latest;
  const pages = [latest];
  const reached = (page: ConversationPage) =>
    page.items.some(
      (item) => item.atMs !== null && item.atMs <= prior.touchedAtMs,
    );
  while (
    pages.length <= GAP_PAGES &&
    pages.at(-1)!.before &&
    !reached(pages.at(-1)!)
  )
    pages.push(await read({ before: pages.at(-1)!.before! }));
  const oldest = pages.at(-1)!;
  const closed = !oldest.before || reached(oldest);
  const ordered = pages.toReversed();
  return {
    ...latest,
    items: ordered.flatMap((page) => page.items),
    results: ordered.flatMap((page) => page.results),
    before: closed ? null : oldest.before,
    delta: closed,
  };
}

/**
 * Reads the unread page of the most recently active chats, without classifying, and names those with
 * a message from a human. The pages are reused by the round's own scan, so no chat is read twice.
 * A chat that cannot be read here reports its failure when its own scan reads it.
 */
export async function readAhead(
  chats: Chat[],
  cursors: Map<string, OrderCursor>,
  read: (chat: Chat, cursor: ConversationCursor) => Promise<ConversationPage>,
): Promise<{ human: Set<string>; pages: Map<string, ConversationPage> }> {
  const unread = chats
    .filter((chat) => {
      const prior = cursors.get(chat.key);
      return !prior || (!!prior.after && chat.touchedAtMs > prior.touchedAtMs);
    })
    .sort((a, b) => b.touchedAtMs - a.touchedAtMs)
    .slice(0, LOOKAHEAD);
  const human = new Set<string>();
  const pages = new Map<string, ConversationPage>();
  for (const chat of unread) {
    try {
      const page = await readUnread(chat, cursors.get(chat.key), (cursor) =>
        read(chat, cursor),
      );
      pages.set(chat.key, page);
      if (
        page.items.some(
          (item) => item.kind === 'user' && item.author === 'human',
        )
      )
        human.add(chat.key);
    } catch {
      /* Reported by the chat's own scan. */
    }
  }
  return { human, pages };
}

/** The saved scan is a progress observation; abandoned processes never appear permanently running. */
/** True while this server runs a scan round against the configured register. */
export function orderScanRunning(config: CentralConfig): boolean {
  return running.has(config.orderRegisterDir);
}

export function orderScanState(config: CentralConfig): OrderScan {
  return withOrders(config, (db) => ({
    totalChats: 0,
    checkedChats: 0,
    completeChats: 0,
    messages: 0,
    phase: 'Inte skannat ännu',
    ...(readOrderMeta(db, 'scan') as Partial<OrderScan> | undefined),
    running:
      running.has(config.orderRegisterDir) ||
      scanLeaseAlive(
        readOrderMeta(db, 'scan-lease') as ScanLease | null | undefined,
      ),
  }));
}

/** Display roles without native provenance cannot establish a human instruction. */
export function orderMessages(
  items: readonly ConversationItem[],
  chatKey: string,
  metadata?: Pick<Chat, 'title' | 'project'>,
): OrderSource[] {
  const messages: OrderSource[] = items.flatMap((item) => {
    const address = {
      project: metadata?.project,
      chatTitle: metadata?.title,
      key: `${chatKey}/${item.id}`,
      chatKey,
      messageId: item.id,
      atMs: item.atMs,
    };
    if (
      item.kind === 'tool' &&
      item.tool?.status === 'completed' &&
      !item.tool.input.endsWith('…') &&
      !item.tool.output.endsWith('…')
    ) {
      return [
        SourceMessage.parse({
          ...address,
          role: 'observation',
          author: 'observation',
          text: JSON.stringify(item.tool),
          observation: { kind: 'tool-result', status: 'completed' },
        }),
      ];
    }
    return item.kind === 'user' || item.kind === 'assistant'
      ? [
          SourceMessage.parse({
            ...address,
            role: item.kind,
            author:
              item.author ?? (item.kind === 'assistant' ? 'agent' : 'unknown'),
            text: item.text.slice(0, 40000),
            truncated: item.text.length >= 39999,
          }),
        ]
      : [];
  });
  if (messages.some((source) => source.truncated))
    throw new Error(
      'Källsidan innehåller förkortad text. Täckningen är ofullständig; markören har inte flyttats.',
    );
  return messages;
}

/** Leaves excess sources unprocessed so a later round resumes the same provider page. */
export function classifierMessages(
  fresh: OrderSource[],
  previous: OrderSource[],
) {
  let size = 0;
  const batch = fresh
    .filter((source) => {
      if (size + source.text.length > 60000) return false;
      size += source.text.length;
      return true;
    })
    .slice(0, 20);
  const combined = [
    ...new Map(
      [
        ...previous.slice(-4).filter((source) => source.text.length < 3000),
        ...batch,
      ].map((source) => [source.key, source]),
    ).values(),
  ].sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
  return { batch, combined };
}

/**
 * One bounded page per selected chat, the one read ahead this round when there is one.
 * A failed page leaves its original cursor available for retry.
 */
async function scanPage(
  config: CentralConfig,
  chat: Chat,
  scan: OrderScan,
  readAheadPage?: ConversationPage,
) {
  const prior = withOrders(config, (db) => orderCursors(db).get(chat.key));
  const page =
    readAheadPage ??
    (await readUnread(chat, prior, (cursor) =>
      readCentralConversation(config, chat.key, cursor),
    ));
  const messages = orderMessages(page.items, chat.key, chat);
  const fresh = withOrders(config, (db) => unprocessedSources(db, messages));
  const context = withOrders(config, (db) => ({
    orders: orderRows(db),
    sources: recentOrderSources(db, chat.key),
  }));
  const { batch, combined } = classifierMessages(fresh, context.sources);
  const result = batch.length
    ? await classifyOrders(combined, context.orders, (input) =>
        executeClassifier(
          input,
          orderSettings(config).classifierModel,
          controllers.get(config.orderRegisterDir)?.signal,
          config.orderClassifierCommand,
        ),
      )
    : { proposals: [] };
  if (batch.length < fresh.length) {
    reconcileOrders(config, combined, result.proposals);
    withOrders(config, (db) =>
      putCursor(db, chat.key, {
        before: null,
        after: null,
        complete: false,
        touchedAtMs: 0,
        ...prior,
        checkedAtMs: Date.now(),
      }),
    );
    scan.messages += batch.length;
    return;
  }
  reconcileOrders(config, combined, result.proposals, {
    key: chat.key,
    value: nextScanCursor(page, prior, chat.touchedAtMs),
  });
  scan.messages += batch.length;
  scan.costUsd =
    (scan.costUsd ?? 0) + ('costUsd' in result ? (result.costUsd ?? 0) : 0);
  if ('model' in result) scan.classifier = result.model;
}

/** Reserves one worker per collection in this server; inference never holds the chat action queue or a DB transaction. */
export function startOrderScan(config: CentralConfig): OrderScan {
  if (!running.has(config.orderRegisterDir)) {
    const token = randomUUID();
    if (!scanLease(config, token)) return orderScanState(config);
    controllers.set(config.orderRegisterDir, new AbortController());
    const work = scanOrders(config, token).finally(() => {
      scanLease(config, token, true);
      running.delete(config.orderRegisterDir);
      controllers.delete(config.orderRegisterDir);
    });
    running.set(config.orderRegisterDir, work);
    void work.catch(() => undefined);
  }
  return orderScanState(config);
}

async function scanOrders(config: CentralConfig, token: string): Promise<void> {
  const scan: OrderScan = {
    running: true,
    phase: 'Läser chattregister…',
    startedAtMs: Date.now(),
    totalChats: 0,
    checkedChats: 0,
    completeChats: 0,
    messages: 0,
  };
  const persist = () =>
    withOrders(config, (db) => putOrderMeta(db, 'scan', scan));
  persist();
  try {
    const inventory = await orderInventory(config);
    const cursors = withOrders(config, orderCursors);
    scan.totalChats = inventory.chats.length;
    if (inventory.errors.length)
      scan.error = `Källa kan inte läsas: ${inventory.errors.join(', ')}`;
    scan.phase = 'Letar efter nya meddelanden från dig…';
    persist();
    const { human, pages } = await readAhead(
      inventory.chats,
      cursors,
      (chat, cursor) => readCentralConversation(config, chat.key, cursor),
    );
    const selected = pendingOrderChats(
      inventory.chats,
      cursors,
      orderSettings(config).chatsPerRun,
      human,
    );
    for (const chat of selected) {
      controllers.get(config.orderRegisterDir)?.signal.throwIfAborted();
      if (!scanLease(config, token))
        throw new Error('En annan skanning tog över samlingen.');
      scan.phase = `Läser ${chat.title}`;
      persist();
      try {
        await scanPage(config, chat, scan, pages.get(chat.key));
      } catch (error) {
        scan.error = recordScanFailure(config, chat.key, error);
      }
    }
    withOrderTransaction(config, assignChatRegisters);
    const all = withOrders(config, orderCursors);
    scan.checkedChats = [...all.values()].filter(
      (cursor) => cursor.checkedAtMs > 0,
    ).length;
    scan.completeChats = [...all.values()].filter(
      (cursor) => cursor.complete && !cursor.error,
    ).length;
    scan.phase = selected.length
      ? 'Omgång klar. Återstående historik läses i följande omgångar.'
      : 'Inga nya meddelanden';
  } catch (error) {
    scan.error =
      error instanceof Error ? error.message : 'Skanningen misslyckades';
  } finally {
    scan.running = false;
    scan.finishedAtMs = Date.now();
    persist();
  }
}

/** Server-owned timer; synthetic test servers never register it. No reminder is sent from this worker. */
export function watchOrders(config: CentralConfig, enabled = true): () => void {
  if (!enabled) return () => undefined;
  let last = 0;
  const timer = setInterval(() => {
    const settings = orderSettings(config);
    if (
      settings.enabled &&
      Date.now() - last >= settings.intervalMinutes * 60000
    ) {
      last = Date.now();
      startOrderScan(config);
    }
  }, 15000);
  timer.unref();
  return () => {
    clearInterval(timer);
    controllers.get(config.orderRegisterDir)?.abort();
  };
}
