import type { Chat } from '../types';
import { chatProvider } from '../shared/provider';
import { text } from './dom';

/** Copies Claude's exact bridge target or Codex's validated deep link; missing bridge ids never fall back to Desktop ids. */
export function chatCopyButton(chat: Chat): HTMLButtonElement | null {
  if (chat.source === 'gemini') return null;
  const claude = chatProvider(chat.source) === 'claude';
  const extra = !claude && chat.source !== 'codex';
  const value = extra ? chat.nativeId : claude ? chat.cliSessionId : chat.href;
  const label = claude || extra ? 'Kopiera id' : 'Kopiera länk';
  const button = text('button', label);
  button.type = 'button';
  button.className = 'copy-chat';
  button.dataset.action = 'copy-chat';
  button.dataset.key = chat.key;
  button.dataset.copyValue = value ?? '';
  button.disabled = !value;
  button.title =
    value ||
    (claude
      ? 'Bryggans sessions-id saknas för den här Claude-chatten.'
      : 'Chatten saknar en giltig Codex-länk.');
  button.setAttribute('aria-label', `${label} för ${chat.title}`);
  button.setAttribute('aria-live', 'polite');
  return button;
}

/** Writes only after this row's explicit click and acknowledges success or failure beside the clicked chat. */
async function copyChat(button: HTMLButtonElement): Promise<void> {
  const value = button.dataset.copyValue;
  if (!value || button.disabled) return;
  button.disabled = true;
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = 'Kopierat';
  } catch {
    button.textContent = 'Kunde inte kopiera';
  } finally {
    button.disabled = false;
  }
}

/** Delegates across refreshed rows without selecting, opening or sending to a chat. */
export function wireChatCopying(): void {
  document.addEventListener('click', (event) => {
    const button =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>('[data-action="copy-chat"]')
        : null;
    if (button) void copyChat(button);
  });
}
