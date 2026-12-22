import {
  DELIVERY_GROUPS,
  ORDER_LABELS,
  deliveryGroup,
  isOpenOrder,
  type Order,
  type OrderSource,
  type OrdersView,
} from '../shared/orders';
import {
  chatButton,
  orderAnchor,
  ownerControl,
  ownerTitle,
  shortTitle,
} from './orderReport';
import { originalChat, originalLinks } from './orderOriginals';
import { text } from './dom';
import { opensInReader, readerButton } from './openChat';
import { orderDate, orderRequest, openOrderOwner } from './orderApi';
import { editOrder } from './orderEditor';
import { handoffButton } from './orderHandoff';
import { followReceipt, ownerReminder, receiptText } from './orderReminder';

/** Plain-language delivery state for an order that has no assessment text. */
const STATUS_NOTES: Record<Order['status'], string> = {
  new: 'Registrerad beställning; inget leveransbesked ännu.',
  working: 'Arbete pågår; slutbevis saknas.',
  waiting: 'Väntar på besked; slutbevis saknas.',
  claimed: 'Ägaren uppger att arbetet är klart; slutbevis saknas.',
  partial: 'Angivna delar har bevis.',
  delivered: 'Levererat inom beställt omfång.',
  postponed: 'Uttryckligen planerad till senare.',
  cancelled: 'Avbruten.',
};

function stages(order: Order): HTMLElement {
  const list = document.createElement('dl');
  list.className = 'stages';
  for (const [term, value] of [
    ['Beställt', orderDate(order.requestedAtMs)],
    ['Bedömt', orderDate(order.checkedAtMs)],
    ['Senaste leveranssignal', orderDate(order.progressAtMs)],
    ['Registrets läge', ORDER_LABELS[order.status]],
    ['Leveranskriterier', order.criteria || 'Inte angivna'],
  ] as const)
    list.append(text('dt', term), text('dd', value));
  return list;
}

function importInspector(order: Order): HTMLElement[] {
  const inspect = text('button', 'Visa ursprungligt importunderlag');
  inspect.type = 'button';
  const output = document.createElement('pre');
  inspect.onclick = () => {
    inspect.disabled = true;
    void orderRequest({ kind: 'inspect', orderId: order.id })
      .then((value) => {
        output.textContent = JSON.stringify(value, null, 2);
      })
      .catch((error: unknown) => {
        output.textContent = String(error);
        inspect.disabled = false;
      });
  };
  return [inspect, output];
}

/** The chat messages an order cites, in its own order. */
function orderSources(order: Order, view: OrdersView): OrderSource[] {
  return order.sourceKeys.flatMap(
    (key) => view.sources.find((source) => source.key === key) ?? [],
  );
}

function quoted(body: string, truncated: boolean): HTMLElement {
  return text(
    'blockquote',
    `${body}${truncated ? '\n[Visar ett utdrag]' : ''}`,
  );
}

/**
 * The order in the requester's own words, oldest first: the register's original messages and the
 * human messages behind it, each with the chat it came from.
 */
function originalWords(order: Order, view: OrdersView): HTMLElement[] {
  const said = [
    ...view.originals
      .filter((original) => original.orderIds.includes(order.id))
      .map((original) => ({
        atMs: original.atMs ?? 0,
        where: [original.title, original.provider].filter(Boolean).join(' · '),
        body: original.text,
        truncated: original.truncated,
        open: originalChat(view, original, 'Öppna chatten'),
      })),
    ...orderSources(order, view)
      .filter((source) => source.author === 'human')
      .map((source) => ({
        atMs: source.atMs ?? 0,
        where: source.chatTitle ?? source.chatKey,
        body: source.text,
        truncated: source.truncated,
        open: chatButton(
          view.owners.find((owner) => owner.key === source.chatKey),
          'Öppna chatten',
        ),
      })),
  ].sort((a, b) => a.atMs - b.atMs);
  if (!said.length)
    return [text('p', 'Det ursprungliga meddelandet finns inte i registret.')];
  return said.flatMap((entry) => {
    const head = document.createElement('p');
    head.append(text('strong', `${orderDate(entry.atMs)} · ${entry.where}`));
    if (entry.open) head.append(' · ', entry.open);
    return [head, quoted(entry.body, entry.truncated)];
  });
}

const TRAIL_AUTHORS: Record<string, string> = {
  agent: 'agentsvar',
  observation: 'verktygsresultat',
};

/** The agent replies and tool results the assessment cites, collapsed below the original. */
function sourceTrail(order: Order, view: OrdersView): HTMLElement[] {
  const trail = orderSources(order, view)
    .filter((source) => source.author !== 'human')
    .sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
  if (!trail.length) return [];
  const details = document.createElement('details');
  details.append(
    text(
      'summary',
      `Agentsvar och verktygsresultat som bedömningen bygger på (${trail.length})`,
    ),
  );
  for (const source of trail)
    details.append(
      text(
        'p',
        `${orderDate(source.atMs ?? 0)} · ${TRAIL_AUTHORS[source.author] ?? 'okänd avsändare'} · ${source.chatTitle ?? source.chatKey}`,
      ),
      quoted(source.text, source.truncated),
    );
  return [details];
}

/** The original order comes first; evidence and the cited chat messages follow. */
function orderDetails(order: Order, view: OrdersView): HTMLElement {
  const details = document.createElement('details');
  details.append(
    text(
      'summary',
      `Källor, leveransnivå och acceptans för ${shortTitle(order)}`,
    ),
    text('h4', 'Ursprunglig beställning'),
    ...originalWords(order, view),
    stages(order),
  );
  for (const requirement of order.requirements)
    details.append(text('p', requirement));
  if (order.evidence.length) {
    const evidence = document.createElement('ul');
    for (const item of order.evidence)
      evidence.append(
        text('li', `${item.verification} · ${item.label} · ${item.ref}`),
      );
    details.append(text('p', 'Leveransevidens:'), evidence);
  }
  details.append(...sourceTrail(order, view));
  if (order.sourceKeys.some((key) => key.startsWith('import:')))
    details.append(...importInspector(order));
  const identity = text('p', `Id: ${order.id} · Revision ${order.revision}`);
  identity.className = 'muted';
  details.append(identity);
  return details;
}

function orderAssignments(
  order: Order,
  view: OrdersView,
  changed: () => Promise<void>,
): HTMLElement[] {
  return order.owners.map((key) => {
    const panel = document.createElement('div');
    const owner = view.owners.find((owner) => owner.key === key);
    if (owner && opensInReader(owner.source) && !owner.archived) {
      panel.append(readerButton(owner.key, `Öppna ${owner.title}`));
    } else if (owner?.href && !owner.archived) {
      const link = text('button', `Öppna ${owner.title}`);
      link.type = 'button';
      const status = text('p', '');
      status.setAttribute('role', 'status');
      link.onclick = () => {
        link.disabled = true;
        void openOrderOwner(owner)
          .then(() => {
            status.textContent =
              'Öppningsbegäran har skickats till providerappen.';
          })
          .catch((error: unknown) => {
            status.textContent = String(error);
          })
          .finally(() => {
            link.disabled = false;
          });
      };
      panel.append(link);
      panel.append(status);
    }
    if (isOpenOrder(order))
      panel.append(
        ownerReminder(
          owner,
          [order],
          changed,
          view.receipts.find(
            (receipt) =>
              receipt.purpose !== 'coordinator' &&
              receipt.ownerKey === key &&
              receipt.orderIds.includes(order.id),
          ),
        ),
      );
    else panel.append(text('p', `Ägare: ${owner?.title ?? key}`));
    return panel;
  });
}

function mappingCell(heading: string, ...body: HTMLElement[]): HTMLElement {
  const cell = document.createElement('div');
  cell.className = 'mapping-cell';
  cell.append(text('h4', heading), ...body);
  return cell;
}

/** The human messages behind an order, else its order date; imported originals link to Original och evidens. */
function humanOriginal(order: Order, view: OrdersView): HTMLElement {
  const imported = originalLinks(view, order);
  if (imported.length) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.append('Mänskligt original: ', ...imported);
    return note;
  }
  const humans = view.sources.filter(
    (source) =>
      order.sourceKeys.includes(source.key) && source.author === 'human',
  );
  const origins = humans
    .map(
      (source) =>
        `${orderDate(source.atMs ?? 0)} · ${source.chatTitle ?? source.key.split(':')[0]}`,
    )
    .join(' · ');
  const note = text(
    'p',
    `Mänskligt original: ${origins || `beställt ${orderDate(order.requestedAtMs)}`}`,
  );
  note.className = 'muted';
  return note;
}

function reminderReceipt(order: Order, view: OrdersView): HTMLElement[] {
  const receipt = view.receipts.find((receipt) =>
    receipt.orderIds.includes(order.id),
  );
  if (!receipt) return [];
  const details = document.createElement('details');
  details.append(text('summary', 'Visa fryst påminnelseunderlag v1'));
  const output = document.createElement('pre');
  details.append(output);
  details.ontoggle = () => {
    if (!details.open || output.textContent) return;
    void orderRequest({ kind: 'handoff', requestId: receipt.id })
      .then((value) => {
        output.textContent = JSON.stringify(value, null, 2);
      })
      .catch((error: unknown) => {
        output.textContent = String(error);
      });
  };
  const prefix = 'Senaste påminnelse: ';
  return [
    followReceipt(
      text('p', `${prefix}${receiptText(receipt)}`),
      receipt.id,
      prefix,
    ),
    details,
  ];
}

/**
 * The person's own decision that an open order is delivered, saved as a manual status that later
 * scans and imports keep. Redigera / tilldela ägare changes it back.
 */
function markDelivered(
  order: Order,
  changed: () => Promise<void>,
): HTMLElement[] {
  const button = text('button', 'Markera som levererad');
  button.type = 'button';
  const status = text('p', '');
  status.setAttribute('role', 'status');
  button.onclick = () => {
    button.disabled = true;
    void orderRequest({
      kind: 'save',
      id: order.id,
      revision: order.revision,
      patch: { status: 'delivered' },
    })
      .then(changed)
      .catch((error: unknown) => {
        button.disabled = false;
        status.textContent = String(error);
      });
  };
  return [button, status];
}

/** Selection, owner actions, editing and reminders stay with the order but out of the reading view. */
function orderActions(
  order: Order,
  view: OrdersView,
  changed: () => Promise<void>,
): HTMLElement {
  const actions = document.createElement('details');
  actions.append(text('summary', `Åtgärder för ${shortTitle(order)}`));
  const select = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'order-select';
  select.append(checkbox, ' Markera för sammanslagning');
  const edit = text('button', 'Redigera / tilldela ägare');
  edit.type = 'button';
  edit.onclick = () => editOrder(order, view.owners, changed);
  actions.append(select, edit);
  if (isOpenOrder(order)) actions.append(...markDelivered(order, changed));
  actions.append(...orderAssignments(order, view, changed));
  if (!order.owners.length)
    actions.append(
      text('p', 'Ägare saknas. Tilldela en chatt för att påminna.'),
    );
  actions.append(...reminderReceipt(order, view));
  return actions;
}

function ownerLine(order: Order, view: OrdersView): HTMLElement {
  const owner = document.createElement('p');
  owner.className = 'owner';
  owner.append(text('strong', 'Leveransansvarig: '));
  order.owners.forEach((key, index) => {
    if (index) owner.append(', ');
    owner.append(ownerControl(view, key));
  });
  if (!order.owners.length) owner.append('Saknas');
  return owner;
}

/** One requirement in the report's layout; receipt state is deliberately separate from delivery status. */
export function orderCard(
  order: Order,
  view: OrdersView,
  changed: () => Promise<void>,
): HTMLElement {
  const group = deliveryGroup(order);
  const card = document.createElement('article');
  card.className = `order-card requirement is-${group ? DELIVERY_GROUPS[group].tone : 'closed'}`;
  card.id = orderAnchor(order);
  card.dataset.orderId = order.id;
  const head = document.createElement('div');
  head.className = 'req-head';
  const badge = text(
    'span',
    group ? DELIVERY_GROUPS[group].label : ORDER_LABELS[order.status],
  );
  badge.className = 'badge';
  head.append(text('h3', order.title), badge);
  const next = document.createElement('p');
  next.append(
    text('strong', 'Nästa steg: '),
    order.remaining || 'Inte angivet.',
  );
  const mapping = document.createElement('div');
  mapping.className = 'mapping-row';
  mapping.append(
    mappingCell(
      'Beställt',
      text('p', order.request),
      humanOriginal(order, view),
    ),
    mappingCell(
      'Leverans / status',
      text('p', order.assessment || STATUS_NOTES[order.status]),
      next,
    ),
  );
  card.append(
    head,
    mapping,
    ownerLine(order, view),
    handoffButton(order),
    orderDetails(order, view),
    orderActions(order, view, changed),
  );
  return card;
}

/**
 * Reminders for the shown register's unfinished orders, the owner with the most first.
 * Owners that cannot be reached are summarised instead of listed.
 */
export function orderOwnerPanels(
  view: OrdersView,
  orders: Order[],
  changed: () => Promise<void>,
): HTMLElement[] {
  const open = orders.filter(isOpenOrder);
  const active = (key: string) =>
    view.owners.some((owner) => owner.key === key && !owner.archived);
  const owned = new Map<string, Order[]>();
  for (const order of open)
    for (const key of order.owners.filter(active))
      owned.set(key, [...(owned.get(key) ?? []), order]);
  const panels: HTMLElement[] = [...owned]
    .sort(
      ([a, first], [b, second]) =>
        second.length - first.length ||
        ownerTitle(view, a).localeCompare(ownerTitle(view, b), 'sv'),
    )
    .map(([key, list]) =>
      ownerReminder(
        view.owners.find((owner) => owner.key === key),
        list,
        changed,
        view.receipts.find(
          (receipt) =>
            receipt.purpose !== 'coordinator' && receipt.ownerKey === key,
        ),
      ),
    );
  const unreachable = open.filter((order) => !order.owners.some(active));
  if (unreachable.length)
    panels.push(
      text(
        'p',
        `${unreachable.length} ofärdiga uppdrag saknar en aktiv ägare och visas inte här. Tilldela en aktiv chatt under Åtgärder i kravet.`,
      ),
    );
  if (!panels.length)
    panels.push(
      text('p', 'Inga ofärdiga uppdrag att påminna om i valt register.'),
    );
  return panels;
}
