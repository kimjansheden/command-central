import {
  DELIVERY_GROUPS,
  deliveryGroup,
  type DeliveryGroup,
  type Order,
  type OrderOwner,
  type OrdersView,
} from '../shared/orders';
import { text } from './dom';
import { orderDate, openOrderOwner } from './orderApi';
import { opensInReader, readerButton } from './openChat';

export const GROUP_ORDER = Object.keys(DELIVERY_GROUPS) as DeliveryGroup[];

/** Orders in the report: cancelled and merged records are left out. */
export function reportOrders(orders: Order[]): Order[] {
  return orders.filter((order) => deliveryGroup(order) !== null);
}

/** A report area: the register's own group, else the project's folder name. */
export function orderArea(order: Order): string {
  if (order.group) return order.group;
  const project = order.project.replace(/[\\/]+$/, '');
  return project.split(/[\\/]/).pop() || 'Utan område';
}

/** Areas in the order their first requirement appears, as in the report. */
export function orderAreas(orders: Order[]): string[] {
  return [...new Set([...orders].sort(byTitle).map(orderArea))];
}

/** Natural order keeps R002 before R010 and dates within titles in sequence. */
export function byTitle(a: Order, b: Order): number {
  return a.title.localeCompare(b.title, 'sv', { numeric: true });
}

/** The identifier part of an imported title ("R012 · …"), else the title itself. */
export function shortTitle(order: Order): string {
  const [head] = order.title.split(' · ');
  return head && head !== order.title && head.length <= 24 ? head : order.title;
}

export function orderAnchor(order: Order): string {
  return `order-${order.id}`;
}

export function ownerTitle(view: OrdersView, key: string): string {
  return view.owners.find((owner) => owner.key === key)?.title ?? key;
}

function count(orders: Order[], group: DeliveryGroup): number {
  return orders.filter((order) => deliveryGroup(order) === group).length;
}

/** A plain-language summary generated from the register, never from a hand-written status text. */
function summaryText(orders: Order[]): string {
  return `TLDR: ${orders.length} krav i ${orderAreas(orders).length} områden. ${count(orders, 'delivered')} är levererade inom beställt omfång, ${count(orders, 'partial')} har verifierat delomfång, ${count(orders, 'incomplete')} är ofullständiga och ${count(orders, 'later')} är planerade till senare. Varje kravrad visar en leveransansvarig och ett aktuellt nästa steg.`;
}

/** The summary and the four evidence-state cards; a card selects its state in the filter. */
export function renderOverview(
  orders: Order[],
  root: {
    summary: HTMLElement;
    asof: HTMLElement;
    groups: HTMLElement;
    scope: HTMLElement;
  },
  pick: (group: DeliveryGroup) => void,
): void {
  root.summary.textContent = summaryText(orders);
  const assessed = Math.max(0, ...orders.map((order) => order.checkedAtMs));
  root.asof.textContent = `Senaste bedömning ${orderDate(assessed)}. Läses direkt ur registret i Command Central.`;
  root.groups.replaceChildren(
    ...GROUP_ORDER.map((group) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `status-card is-${DELIVERY_GROUPS[group].tone}`;
      card.dataset.deliveryGroup = group;
      card.append(
        text('strong', DELIVERY_GROUPS[group].total(count(orders, group))),
        text('p', DELIVERY_GROUPS[group].description),
      );
      card.onclick = () => pick(group);
      return card;
    }),
  );
  root.scope.textContent = `Sammanräkningen gäller de ${orders.length} spårade beställningarna.`;
}

function orderLink(order: Order, label = shortTitle(order)): HTMLAnchorElement {
  const link = text('a', label);
  link.href = `#${orderAnchor(order)}`;
  return link;
}

/** A link-styled button that opens the chat; null when the chat cannot be opened. */
export function chatButton(
  owner: OrderOwner | undefined,
  label: string,
): HTMLButtonElement | null {
  if (owner && opensInReader(owner.source) && !owner.archived) {
    const read = readerButton(owner.key, label);
    read.className = 'link-button';
    return read;
  }
  if (!owner?.href || owner.archived) return null;
  const open = text('button', label);
  open.type = 'button';
  open.className = 'link-button';
  open.title = 'Öppna chatten';
  open.onclick = () => void openOrderOwner(owner).catch(() => undefined);
  return open;
}

/** The owner's name, opening the chat when it can be opened. */
export function ownerControl(view: OrdersView, key: string): HTMLElement {
  const owner = view.owners.find((owner) => owner.key === key);
  return (
    chatButton(owner, owner?.title ?? key) ??
    text('span', owner?.title ?? (key || 'Utan leveransansvarig'))
  );
}

function ownerHeading(view: OrdersView, key: string): HTMLElement {
  const heading = document.createElement('h3');
  heading.append(ownerControl(view, key));
  return heading;
}

/** Orders grouped by each responsible owner in report order; an order without owner is unassigned. */
function byOwner(orders: Order[]): Map<string, Order[]> {
  const owners = new Map<string, Order[]>();
  for (const order of [...orders].sort(byTitle))
    for (const key of order.owners.length ? order.owners : [''])
      owners.set(key, [...(owners.get(key) ?? []), order]);
  return owners;
}

/** Next steps: each owner's requirements that are not yet delivered, with what remains. */
export function renderNextSteps(
  view: OrdersView,
  orders: Order[],
  root: HTMLElement,
): void {
  const open = orders.filter((order) =>
    ['partial', 'incomplete'].includes(deliveryGroup(order) ?? ''),
  );
  if (!open.length) {
    root.replaceChildren(
      text('p', 'Alla krav är levererade eller planerade till senare.'),
    );
    return;
  }
  root.replaceChildren(
    ...[...byOwner(open)].map(([key, owned]) => {
      const card = document.createElement('article');
      card.className = 'card';
      const list = document.createElement('ol');
      for (const order of owned) {
        const item = document.createElement('li');
        item.append(
          orderLink(order, order.title),
          text(
            'span',
            `: ${(order.remaining || 'Nästa steg är inte angivet.').slice(0, 280)}`,
          ),
        );
        list.append(item);
      }
      card.append(ownerHeading(view, key), list);
      return card;
    }),
  );
}

/** One card per responsible owner, linking to each of their requirements. */
export function renderOwnerCards(
  view: OrdersView,
  orders: Order[],
  root: HTMLElement,
): void {
  root.replaceChildren(
    ...[...byOwner(orders)].map(([key, owned]) => {
      const card = document.createElement('article');
      card.className = 'status-card owner-index';
      const links = document.createElement('p');
      links.append('Krav: ');
      owned.forEach((order, index) => {
        if (index) links.append(', ');
        links.append(orderLink(order));
      });
      card.append(ownerHeading(view, key), links);
      return card;
    }),
  );
}
