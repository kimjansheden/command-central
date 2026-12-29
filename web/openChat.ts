import './desktopBridge';
import { extraSource } from '../shared/extraSources';
import type { Chat } from '../types';
import { text } from './dom';
import type { BrowserView } from './render';

/** These chats have no app link to follow, so "Öppna" shows them in the reading view. */
export function opensInReader(source: Chat['source']): boolean {
  return extraSource(source) || source === 'gemini' || source === 'claude-cli';
}

/** A button that shows one chat in the reading view, which handles the click itself. */
export function readerButton(key: string, label: string): HTMLButtonElement {
  const button = text('button', label);
  button.type = 'button';
  button.dataset.action = 'read';
  button.dataset.key = key;
  return button;
}

/** Archived Claude chats require native restoration. Navigation disables only the requested chat; source refreshes and mutations do not block it. */
export function renderOpenButton(
  button: HTMLButtonElement,
  chat: Chat | undefined,
  view: BrowserView,
): void {
  const pending = !!chat && !!view.openingKeys?.has(chat.key);
  const reason =
    chat?.archived && chat.source === 'claude'
      ? 'Chatten är arkiverad i Claude. Återställ den i Claude Desktop innan du öppnar den. Läs visar samtalet här.'
      : !chat?.href
        ? 'Chatten saknar en giltig länk till providerappen. Använd Läs för att visa samtalet här.'
        : pending
          ? 'En öppningsbegäran för den här chatten pågår.'
          : '';
  button.dataset.action = 'open';
  button.dataset.key = chat?.key ?? '';
  button.disabled = !!reason;
  button.title = reason || 'Öppna chatten i providerappen';
  button.textContent = pending ? 'Öppnar…' : 'Öppna';
}

/** Sends one bounded navigation request, without sending a message or rereading the dashboard afterward. */
async function openProviderChat(
  view: BrowserView,
  key: string,
  render: () => void,
): Promise<void> {
  const pending = (view.openingKeys ??= new Set());
  if (pending.has(key)) return;
  pending.add(key);
  render();
  let timer = 0;
  try {
    const nativeOpen = window.commandCentral?.openChat;
    const chat = view.snapshot?.chats.find((item) => item.key === key);
    if (nativeOpen && chat?.href)
      await Promise.race([
        nativeOpen(chat.href),
        new Promise<never>((_resolve, reject) => {
          timer = window.setTimeout(
            () => reject(new Error('Open timeout')),
            15000,
          );
        }),
      ]);
    else {
      const response = await fetch('/api/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Command-Central-Client': 'dashboard',
        },
        body: JSON.stringify({ action: 'open', chatKey: key }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('Open failed');
    }
    view.notice = 'Öppningsbegäran har skickats till providerappen.';
  } catch {
    view.notice =
      'Öppningsbegäran kunde inte bekräftas. Kontrollera providerappen och försök igen vid behov.';
  } finally {
    window.clearTimeout(timer);
    pending.delete(key);
    render();
  }
}

/** Shares the same navigation path between row buttons and the reading view. */
export function wireChatOpening(view: BrowserView, render: () => void): void {
  document.addEventListener('click', (event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-action="open"]')
        : null;
    const key = target?.dataset.key;
    if (key) void openProviderChat(view, key, render);
  });
}
