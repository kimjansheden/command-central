import { setImmediate } from 'node:timers/promises';
import type { Chat } from '../types';
import type {
  ConversationCursor,
  ConversationPage,
} from '../chat-core/shared/contracts';

export type ReadPage = (
  key: string,
  cursor: ConversationCursor,
) => Promise<ConversationPage>;

/**
 * Walks every older page, including empty scan windows, and returns the user
 * and assistant messages oldest first. Tool output and injected context stay
 * out, exactly as in the reading view.
 */
export async function conversationMessages(
  chat: Chat,
  read: ReadPage,
): Promise<string[]> {
  const pages: string[][] = [];
  const visited = new Set<string>();
  let before: string | undefined;
  do {
    const page = await read(chat.key, before ? { before } : {});
    pages.push(
      page.items
        .filter((item) => item.kind === 'user' || item.kind === 'assistant')
        .map((item) => item.text),
    );
    if (page.before && visited.has(page.before))
      throw new Error('Repeated conversation cursor');
    before = page.before ?? undefined;
    if (before) visited.add(before);
    await setImmediate();
  } while (before);
  return pages.reverse().flat();
}
