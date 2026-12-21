import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  OrderRecord,
  deliveryProgress,
  type Order,
  type OrderSource,
  type OrderCursor,
} from '../shared/orders';
import type { CentralConfig } from './config';
import type { Proposals } from './orderClassifier';
import { completeOrderContext } from './orderClassifier';
import { importedOrder } from './orderImport';
import {
  withOrderTransaction,
  orderRows,
  orderSources,
  putOrder,
  putCursor,
} from './orderStore';

/** Delivery acceptance is a separate authority check from changes to requested scope. */
function deliveryConfirmation(
  proposal: Proposals['proposals'][number],
  sources: OrderSource[],
) {
  const confirmations = sources.filter(
    (source) => source.author === 'human' && confirmsDelivery(source.text),
  );
  if (proposal.confidence < 0.95 || !confirmations.length) return null;
  return confirmations.map((source) => ({
    label: 'Mänsklig leveransbekräftelse',
    ref: source.key,
    verification: 'human' as const,
  }));
}

export function sourceFingerprint(source: OrderSource): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        source.key,
        source.role,
        source.author,
        source.text,
        source.atMs,
        source.truncated,
        source.observation,
      ]),
    )
    .digest('hex');
}

export function unprocessedSources(
  db: DatabaseSync,
  messages: OrderSource[],
): OrderSource[] {
  const query = db.prepare('SELECT fingerprint FROM sources WHERE key=?');
  return messages.filter(
    (source) =>
      query.get(source.key)?.['fingerprint'] !== sourceFingerprint(source),
  );
}

/** Sources, proposals and the page cursor commit together; failed inference can safely replay the same page. */
export function reconcileOrders(
  config: CentralConfig,
  messages: OrderSource[],
  proposals: Proposals['proposals'],
  cursor?: { key: string; value: OrderCursor },
): void {
  withOrderTransaction(config, (db) => {
    const fresh = unprocessedSources(db, messages);
    const allowed = new Map(messages.map((source) => [source.key, source]));
    const orders = orderRows(db);
    for (const proposal of proposals) {
      if (proposal.sourceKeys.some((key) => !allowed.has(key)))
        throw new Error('Granskarens källhänvisning kunde inte styrkas.');
      if (
        proposal.sourceKeys.some((key) =>
          fresh.some((source) => source.key === key),
        )
      )
        applyProposal(db, orders, allowed, proposal);
    }
    for (const source of fresh)
      db.prepare(
        'INSERT INTO sources VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET body=excluded.body, fingerprint=excluded.fingerprint',
      ).run(source.key, JSON.stringify(source), sourceFingerprint(source));
    if (cursor) putCursor(db, cursor.key, cursor.value);
  });
}

/** Context from an older human message cannot authorize a later agent's scope or status decision. */
export function humanAuthority(sources: OrderSource[], previous?: Order) {
  const humans = sources.filter(
    (source) => source.author === 'human' && source.role === 'user',
  );
  const previousAt = previous?.humanAtMs ?? previous?.stateAtMs ?? 0;
  const atMs = Math.max(
    previousAt,
    ...humans.map((source) => source.atMs ?? 0),
  );
  return {
    present: humans.length > 0,
    atMs,
    fresh: humans.length > 0 && (!previous || atMs > previousAt),
  };
}

/**
 * Cancellations, postponements, deliveries and verified partial scopes
 * survive later agent replies; an agent's claim is not evidence and never
 * changes an evidence state. A new human decision may supersede them.
 */
export function preserveOrderStatus(
  previous: Order | undefined,
  proposal: Proposals['proposals'][number],
  humanChange: boolean,
): boolean {
  if (!previous) return false;
  const evidenced = ['delivered', 'partial'].includes(previous.status);
  if (evidenced && proposal.kind === 'claim') return true;
  if (humanChange) return false;
  return evidenced || ['cancelled', 'postponed'].includes(previous.status);
}

/** Enforces source authority before any proposed fields reach persistence. */
export function authorizedPatch(
  proposal: Proposals['proposals'][number],
  sources: OrderSource[],
  previous?: Order,
) {
  const authority = humanAuthority(sources, previous);
  if (!authority.present && !['update', 'claim'].includes(proposal.kind))
    throw new Error(
      'En agent kan inte skapa eller godkänna en mänsklig beställning.',
    );
  if (
    !authority.fresh &&
    ['accept', 'cancel', 'postpone'].includes(proposal.kind)
  )
    return {};
  const patch = deliveryPatch(proposal, sources, previous);
  if (!patch) return null;
  if (!authority.fresh)
    for (const key of [
      'title',
      'request',
      'criteria',
      'owners',
      'project',
      'requirements',
    ] as const)
      delete patch[key];
  if (
    !authority.fresh &&
    ['cancelled', 'postponed'].includes(patch.status ?? '')
  )
    delete patch.status;
  if (preserveOrderStatus(previous, proposal, authority.fresh))
    delete patch.status;
  const knownOwners = new Set([
    ...sources.map((source) => source.chatKey),
    ...(previous?.owners ?? []),
  ]);
  if (patch.owners?.some((owner) => !knownOwners.has(owner)))
    throw new Error('Granskaren föreslog en okänd ägare.');
  for (const field of previous?.manualFields ?? [])
    delete patch[field as keyof typeof patch];
  return patch;
}

/** Only source-reader observations can strengthen an automatic delivery claim. */
export function isNativeOrderObservation(source: OrderSource): boolean {
  return (
    source.author === 'observation' &&
    source.role === 'observation' &&
    source.observation?.status === 'completed' &&
    !source.truncated
  );
}

function observedDeliveryEvidence(
  proposal: Proposals['proposals'][number],
  sources: OrderSource[],
  previous?: Order,
) {
  if (proposal.confidence < 0.95 || proposal.patch.remaining !== '') return [];
  if (previous && !completeOrderContext(previous)) return [];
  const requestedAt = previous?.requestedAtMs ?? originalRequestTime(sources);
  if (!requestedAt) return [];
  return sources
    .filter(
      (source) =>
        isNativeOrderObservation(source) && (source.atMs ?? 0) >= requestedAt,
    )
    .map((source) => ({
      label: 'Observerat verktygsresultat för beställda leveranskriterier',
      ref: source.key,
      verification: 'verified' as const,
    }));
}

/** Assertions stay reported. Complete native observations or explicit human acceptance can strengthen them. */
function deliveryPatch(
  proposal: Proposals['proposals'][number],
  sources: OrderSource[],
  previous?: Order,
) {
  const patch = { ...proposal.patch };
  // A verified partial scope is a register assessment; classification records work in progress.
  if (patch.status === 'partial') patch.status = 'working';
  if (proposal.kind === 'cancel') patch.status = 'cancelled';
  if (proposal.kind === 'postpone') patch.status = 'postponed';
  if (patch.evidence)
    patch.evidence = patch.evidence.map((evidence) => ({
      ...evidence,
      verification: 'reported' as const,
    }));
  if (proposal.kind === 'claim') patch.status = 'claimed';
  else if (patch.status === 'delivered') {
    const observed = observedDeliveryEvidence(proposal, sources, previous);
    patch.status = observed.length ? 'delivered' : 'claimed';
    if (observed.length)
      patch.evidence = [...(patch.evidence ?? []), ...observed];
  }
  if (proposal.kind === 'accept') {
    const confirmations = deliveryConfirmation(proposal, sources);
    if (!confirmations) return null;
    patch.status = 'delivered';
    patch.evidence = [...(patch.evidence ?? []), ...confirmations];
  }
  return patch;
}

/** Order date follows the earliest cited human request, including older history discovered later. */
export function originalRequestTime(
  sources: OrderSource[],
  previous?: Order,
): number {
  const times = [
    previous?.requestedAtMs ?? 0,
    ...sources
      .filter((source) => source.author === 'human')
      .map((source) => source.atMs ?? 0),
  ].filter((time) => time > 0);
  return times.length ? Math.min(...times) : 0;
}

/**
 * The one register whose imported orders the chats behind these human messages are responsible for.
 * Only imported orders count, so an order placed here never pulls in its own chat's other orders.
 * Chats responsible for imported orders in several registers, or in none, give no register.
 */
export function chatRegister(orders: Order[], sources: OrderSource[]): string {
  return registerForChats(
    orders,
    sources
      .filter((source) => source.author === 'human')
      .map((source) => source.chatKey),
  );
}

/** The one register whose imported orders these chats are responsible for; empty when none or several. */
export function registerForChats(orders: Order[], chatKeys: string[]): string {
  const chats = new Set(chatKeys);
  const registers = new Set(
    orders
      .filter(
        (order) =>
          order.register &&
          !order.mergedInto &&
          importedOrder(order) &&
          order.owners.some((owner) => chats.has(owner)),
      )
      .map((order) => order.register),
  );
  return registers.size === 1 ? [...registers][0]! : '';
}

/**
 * Keeps every order found in chats in the register its human sources point to, also when that link
 * is found after the order was created, and moves one that is no longer supported back out.
 * Orders without human sources are left as they are.
 */
export function assignChatRegisters(db: DatabaseSync): number {
  const orders = orderRows(db);
  let changed = 0;
  for (const order of orders) {
    if (order.mergedInto || importedOrder(order)) continue;
    const sources = orderSources(db, order.sourceKeys);
    // An order without human messages (entered in the dashboard or registered by a chat) keeps its register.
    if (!sources.some((source) => source.author === 'human')) continue;
    const register = chatRegister(orders, sources);
    if (register === order.register) continue;
    putOrder(
      db,
      OrderRecord.parse({
        ...order,
        register,
        revision: order.revision + 1,
        updatedAtMs: Date.now(),
      }),
    );
    changed++;
  }
  return changed;
}

/** Native order ids take precedence; identical requests citing the same source coalesce within a batch. */
export function matchingProposalOrder(
  orders: Order[],
  proposal: Proposals['proposals'][number],
): Order | undefined {
  if (proposal.targetId)
    return orders.find((order) => order.id === proposal.targetId);
  if (proposal.kind !== 'create' || !proposal.patch.request) return undefined;
  const request = proposal.patch.request.trim().normalize('NFKC').toLowerCase();
  return orders.find(
    (order) =>
      order.request.trim().normalize('NFKC').toLowerCase() === request &&
      proposal.sourceKeys.some((key) => order.sourceKeys.includes(key)),
  );
}

function applyProposal(
  db: DatabaseSync,
  orders: Order[],
  allowed: Map<string, OrderSource>,
  proposal: Proposals['proposals'][number],
): void {
  const cited = proposal.sourceKeys.map((key) => allowed.get(key));
  if (
    cited.some(
      (source) => !source || source.author === 'unknown' || source.truncated,
    )
  )
    throw new Error('Granskarens källhänvisning kunde inte styrkas.');
  const sources = cited as OrderSource[];
  const previous = matchingProposalOrder(orders, proposal);
  if (proposal.kind !== 'create' && !previous)
    throw new Error('Okänd beställning i granskningsresultatet.');
  if (previous?.mergedInto) return;
  const now = Date.now();
  const sourceAt = Math.max(...sources.map((source) => source.atMs ?? 0));
  const baseline = previous ?? {
    id: randomUUID(),
    revision: 0,
    requestedAtMs: originalRequestTime(sources, previous),
    progressAtMs: 0,
    stateAtMs: 0,
    sourceKeys: [],
  };
  const patch = authorizedPatch(proposal, sources, previous);
  if (!patch) return;
  const authority = humanAuthority(sources, previous);
  if (previous && sourceAt < previous.stateAtMs && !authority.fresh) {
    delete patch.status;
    delete patch.remaining;
  }
  const progress = deliveryProgress(previous, patch);
  const next = OrderRecord.parse({
    progressAtMs: sourceAt,
    ...(previous ? {} : { register: chatRegister(orders, sources) }),
    ...previous,
    ...patch,
    requestedAtMs: originalRequestTime(sources, previous),
    id: baseline.id,
    revision: baseline.revision + 1,
    updatedAtMs: now,
    checkedAtMs: now,
    stateAtMs: Math.max(baseline.stateAtMs, sourceAt),
    humanAtMs: authority.atMs,
    ...(progress
      ? { progressAtMs: Math.max(baseline.progressAtMs, sourceAt) }
      : {}),
    confidence: proposal.confidence,
    reviewRequired: previous?.reviewRequired || proposal.confidence < 0.8,
    sourceKeys: [...new Set([...baseline.sourceKeys, ...proposal.sourceKeys])],
  });
  putOrder(db, next);
  if (previous) orders.splice(orders.indexOf(previous), 1, next);
  else orders.push(next);
}

/** Acceptance concerns a delivered result, never a bare approval to start or finish planning. */
export function confirmsDelivery(text: string): boolean {
  if (/\b(?:inte|not|ännu|doesn.t|does not)\b/iu.test(text)) return false;
  return /\b(?:det (?:fungerar|funkar)|(?:leveransen|resultatet|uppdraget) (?:är (?:godkän[dt]|leverera[dt]|kla[rt]+)|godkänns)|godkänner (?:leveransen|resultatet)|(?:delivery|result) (?:is )?(?:accepted|verified)|(?:it|this) works)\b/iu.test(
    text,
  );
}
