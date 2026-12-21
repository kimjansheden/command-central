import { orderHandoffText } from '../shared/orderHandoff';
import type { Order, OrdersView } from '../shared/orders';
import { text } from './dom';
import { orderRequest } from './orderApi';

const LABEL = 'Kopiera beställning';
const FEEDBACK_MS = 3000;

/**
 * Reads the order from the register at the moment of the click, so the copy
 * never reflects a stale card, then writes the handoff text to the clipboard.
 * It only reads: owner, status and chats are left as they are.
 */
async function copyOrder(orderId: string): Promise<string> {
  const view = await orderRequest<OrdersView>({ kind: 'list' });
  const order = view.orders.find((candidate) => candidate.id === orderId);
  if (!order) throw new Error('Beställningen finns inte längre i registret.');
  await navigator.clipboard.writeText(orderHandoffText(order, view).text);
  return 'Kopierad';
}

/** A copy button for one order card, shown whatever the order's status. */
export function handoffButton(order: Order): HTMLElement {
  const wrap = document.createElement('p');
  wrap.className = 'order-handoff';
  const button = text('button', LABEL);
  button.type = 'button';
  button.className = 'copy-order';
  button.dataset.action = 'copy-order';
  button.setAttribute('aria-label', `${LABEL}: ${order.title}`);
  button.title =
    'Kopierar hela beställningen som ett första meddelande till en ny chatt. Inget ändras i registret.';
  const status = text('span', '');
  status.className = 'copy-order-status';
  status.setAttribute('role', 'status');
  let reset: number | undefined;
  button.onclick = () => {
    button.disabled = true;
    window.clearTimeout(reset);
    void copyOrder(order.id)
      .then((done) => {
        button.textContent = done;
        status.textContent = '';
      })
      .catch((error: unknown) => {
        button.textContent = 'Kunde inte kopiera';
        status.textContent = ` ${error instanceof Error ? error.message : String(error)}`;
      })
      .finally(() => {
        button.disabled = false;
        reset = window.setTimeout(() => {
          button.textContent = LABEL;
        }, FEEDBACK_MS);
      });
  };
  wrap.append(button, status);
  return wrap;
}
