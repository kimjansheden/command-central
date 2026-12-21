import type {
  Order,
  OrderCoverage,
  OrderOriginal,
  OrderRegister,
  OrdersView,
} from '../shared/orders';
import { text } from './dom';
import { orderDate } from './orderApi';
import { chatButton, orderAnchor, shortTitle } from './orderReport';

/** Original messages are anchored by their place in the view, which is unique across registers. */
export function originalAnchor(
  view: OrdersView,
  original: OrderOriginal,
): string {
  return `original-${view.originals.indexOf(original)}`;
}

function originalLabel(original: OrderOriginal): string {
  return [original.provider, original.line && `L${original.line}`]
    .filter(Boolean)
    .join(' ');
}

/** The original messages behind an order, as links into Original och evidens. */
export function originalLinks(view: OrdersView, order: Order): HTMLElement[] {
  return view.originals
    .filter((original) => original.orderIds.includes(order.id))
    .flatMap((original, index) => {
      const link = text(
        'a',
        [orderDate(original.atMs ?? 0), originalLabel(original)]
          .filter(Boolean)
          .join(' · '),
      );
      link.href = `#${originalAnchor(view, original)}`;
      return index ? [text('span', ' · '), link] : [link];
    });
}

/** A paragraph with an optional bold lead label, followed by its bullet items. */
function coverageBlock(block: OrderCoverage): HTMLElement[] {
  const nodes: HTMLElement[] = [];
  if (block.label || block.text) {
    const paragraph = document.createElement('p');
    if (block.label)
      paragraph.append(
        text('strong', block.label.replace(/:?$/, ':')),
        block.text ? ' ' : '',
      );
    paragraph.append(block.text);
    nodes.push(paragraph);
  }
  if (block.items.length) {
    const list = document.createElement('ul');
    list.append(...block.items.map((item) => text('li', item)));
    nodes.push(list);
  }
  return nodes;
}

/** Each register's own heading when several registers are shown together. */
function registerHeadings(
  registers: OrderRegister[],
  body: (register: OrderRegister) => HTMLElement[],
): HTMLElement[] {
  return registers.flatMap((register) => [
    ...(registers.length > 1
      ? [text('h3', register.title || register.name)]
      : []),
    ...body(register),
  ]);
}

/** The registers' coverage notes in their own words; false when none of them has any. */
export function renderCoverage(
  registers: OrderRegister[],
  root: HTMLElement,
): boolean {
  const described = registers.filter((register) => register.coverage.length);
  root.replaceChildren(
    ...registerHeadings(described, (register) =>
      register.coverage.flatMap(coverageBlock),
    ),
  );
  return described.length > 0;
}

function citingLinks(view: OrdersView, original: OrderOriginal): HTMLElement {
  const links = document.createElement('p');
  view.orders
    .filter((order) => original.orderIds.includes(order.id))
    .forEach((order, index) => {
      if (index) links.append(', ');
      const link = text('a', shortTitle(order));
      link.href = `#${orderAnchor(order)}`;
      links.append(link);
    });
  return links;
}

/** Opens the original's chat when exactly one known chat has its thread id; null otherwise. */
export function originalChat(
  view: OrdersView,
  original: OrderOriginal,
  label: string,
): HTMLButtonElement | null {
  const chats = view.owners.filter(
    (owner) => original.thread && owner.nativeId === original.thread,
  );
  return chats.length === 1 ? chatButton(chats[0], label) : null;
}

/** One collapsed original: provenance, the chat, the raw file, an excerpt and the citing requirements. */
function originalDetails(
  view: OrdersView,
  original: OrderOriginal,
): HTMLElement {
  const details = document.createElement('details');
  details.className = 'original';
  details.id = originalAnchor(view, original);
  const time = original.atMs
    ? new Date(original.atMs).toLocaleString('sv-SE')
    : 'Datum saknas';
  details.append(
    text(
      'summary',
      [time, original.title, originalLabel(original)]
        .filter(Boolean)
        .join(' · '),
    ),
  );
  if (original.provenance) details.append(text('p', original.provenance));
  const chat = originalChat(view, original, 'Öppna källchatten');
  if (chat || original.path) {
    const where = document.createElement('p');
    if (chat) where.append(chat, original.path ? ' · ' : '');
    if (original.path)
      where.append('Originalfil: ', text('code', original.path));
    details.append(where);
  }
  if (original.text)
    details.append(
      text(
        'blockquote',
        `${original.text}${original.truncated ? '\n[Visar ett utdrag]' : ''}`,
      ),
    );
  const record = document.createElement('p');
  record.append('Källpost: ', text('code', original.id), '.');
  details.append(record);
  if (original.sha256) {
    const hash = text(
      'p',
      `SHA-256 för den lästa filversionen: ${original.sha256}`,
    );
    hash.className = 'muted';
    details.append(hash);
  }
  details.append(citingLinks(view, original));
  return details;
}

/** The registers' original messages, oldest first; false when none of them has any. */
export function renderOriginals(
  view: OrdersView,
  registers: OrderRegister[],
  root: HTMLElement,
): boolean {
  const shown = registers.filter((register) =>
    view.originals.some((original) => original.register === register.name),
  );
  root.replaceChildren(
    ...registerHeadings(shown, (register) =>
      view.originals
        .filter((original) => original.register === register.name)
        .map((original) => originalDetails(view, original)),
    ),
  );
  return shown.length > 0;
}
