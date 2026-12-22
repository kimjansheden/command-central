import type {
  Order,
  OrderOwner,
  OrderReminder,
  OrdersView,
} from '../shared/orders';
import {
  matchesSearch,
  metadataSearchRank,
  searchTerms,
} from '../shared/search';
import { chatProvider } from '../shared/provider';
import { control, text } from './dom';
import { orderRequest } from './orderApi';
import { followReceipt, receiptText } from './orderReminder';

const SHOWN = 50;

/** Chats that can receive the request, found with the chat list's own search rules. */
export function coordinatorChoices(
  owners: OrderOwner[],
  query: string,
): OrderOwner[] {
  const terms = searchTerms(query);
  const chats = owners.filter(
    (owner) =>
      !owner.archived &&
      owner.source !== 'gemini' &&
      matchesSearch(
        terms,
        `${owner.title} ${owner.project} ${owner.nativeId}`,
        undefined,
      ),
  );
  return terms.length
    ? chats.sort(
        (a, b) => metadataSearchRank(a, terms) - metadataSearchRank(b, terms),
      )
    : chats;
}

function choiceLabel(
  owner: OrderOwner,
  chosen: boolean,
  choose: () => void,
): HTMLLabelElement {
  const label = document.createElement('label');
  const radio = document.createElement('input');
  radio.type = 'radio';
  radio.name = 'coordinator';
  radio.value = owner.key;
  radio.checked = chosen;
  radio.onchange = choose;
  label.append(
    radio,
    text('span', owner.title),
    text(
      'small',
      [owner.project.split(/[\\/]/).pop(), chatProvider(owner.source)]
        .filter(Boolean)
        .join(' · '),
    ),
  );
  return label;
}

/**
 * Lets the operator pick an existing chat for the shown incomplete orders.
 * Choosing marks the chat; only the explicit send button sends, once per opening.
 */
export function chooseCoordinator(
  view: OrdersView,
  orders: Order[],
  link: string,
  changed: () => Promise<void>,
): void {
  const dialog = control<HTMLDialogElement>('#coordinator-dialog');
  const search = control<HTMLInputElement>('#coordinator-search');
  const send = control<HTMLButtonElement>('#coordinator-send');
  const status = control('#orders-coordinate-status');
  const owners = new Set(orders.flatMap((order) => order.owners));
  control('#coordinator-scope').textContent =
    `${orders.length} ofullständiga krav hos ${owners.size} ägare skickas med en länk till samlingssidan och en punktlista över ansvariga ägare.`;
  let chosen: OrderOwner | undefined;
  const render = () => {
    const choices = coordinatorChoices(view.owners, search.value);
    control('#coordinator-chats').replaceChildren(
      ...choices.slice(0, SHOWN).map((owner) =>
        choiceLabel(owner, owner.key === chosen?.key, () => {
          chosen = owner;
          send.disabled = false;
          send.textContent = `Skicka till ${owner.title}`;
        }),
      ),
    );
    control('#coordinator-count').textContent =
      choices.length > SHOWN
        ? `Visar ${SHOWN} av ${choices.length} chattar. Sök för att begränsa.`
        : `${choices.length} chattar`;
  };
  const requestId = crypto.randomUUID();
  control<HTMLFormElement>('#coordinator-form').onsubmit = (event) => {
    event.preventDefault();
    const coordinator = chosen;
    if (!coordinator || send.disabled) return;
    send.disabled = true;
    dialog.close();
    status.textContent = 'Sparar sändavsikt och fryser underlaget…';
    followReceipt(status, requestId, `${coordinator.title}: `);
    void orderRequest<OrderReminder>({
      kind: 'coordinate',
      requestId,
      coordinatorKey: coordinator.key,
      orderIds: orders.map((order) => order.id),
      link,
    })
      .then(async (receipt) => {
        status.textContent = `${coordinator.title}: ${receiptText(receipt)}`;
        await changed();
      })
      .catch((error: unknown) => {
        status.textContent = `${String(error)} Sändnings-id: ${requestId}. Läs om vyn för kvitto; inget automatiskt omförsök görs.`;
      });
  };
  control('#coordinator-close').onclick = () => dialog.close();
  // Enter in the search field filters; it never sends.
  search.onkeydown = (event) => {
    if (event.key === 'Enter') event.preventDefault();
  };
  search.oninput = render;
  search.value = '';
  send.disabled = true;
  send.textContent = 'Skicka till samordnaren';
  render();
  dialog.showModal();
  search.focus();
}
