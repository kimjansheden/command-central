import './desktopBridge';
import {
  ORDER_LABELS,
  type OrdersCommand,
  type OrderOwner,
} from '../shared/orders';
import { text } from './dom';
import { api } from './transport';

/** Order writes are never retried by transport; callers retain the request id for uncertain reminders. */
export async function orderRequest<T>(command: OrdersCommand): Promise<T> {
  const response = await api('/api/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'dashboard',
    },
    body: JSON.stringify({ action: 'orders', command }),
  });
  const body = await response.json();
  if (!response.ok || (body && typeof body === 'object' && 'error' in body))
    throw new Error(
      body && typeof body === 'object' && 'error' in body
        ? String(body.error)
        : 'Beställningarna kunde inte läsas.',
    );
  return body as T;
}

export function orderDate(value: number): string {
  return value
    ? new Date(value).toLocaleString('sv-SE', {
        dateStyle: 'short',
        timeStyle: 'short',
      })
    : 'Datum saknas';
}

/** Both editing and filtering use the same Swedish delivery labels. */
export function orderStatusOptions(): HTMLOptionElement[] {
  return Object.entries(ORDER_LABELS).map(([value, label]) => {
    const option = text('option', label);
    option.value = value;
    return option;
  });
}

/** Electron routes native links through its isolated preload; ordinary browsers use the server's bounded opener. */
export async function openOrderOwner(owner: OrderOwner): Promise<void> {
  if (!owner.href || owner.archived)
    throw new Error('Ägaren saknar en aktiv chattlänk.');
  if (window.commandCentral?.openChat) {
    await window.commandCentral.openChat(owner.href);
    return;
  }
  const response = await api('/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'open', chatKey: owner.key }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error('Chattens öppningsbegäran kunde inte bekräftas.');
}
