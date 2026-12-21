import type { Request } from '../types';
import { control } from './dom';
import type { BrowserView } from './render';

/** Mouse and keyboard alternatives submit the same atomic move and merge actions. */
export function wireFamilyGestures(
  view: BrowserView,
  act: (request: Request, trigger?: 'command' | 'drag-drop') => Promise<void>,
): void {
  control<HTMLButtonElement>('#move-chats').onclick = () => {
    const groupId = control<HTMLSelectElement>('#move-target').value;
    if (groupId)
      void act({ action: 'move-chats', groupId, chatKeys: [...view.selected] });
  };
  control<HTMLButtonElement>('#unassign-chats').onclick = () => {
    void act({
      action: 'move-chats',
      groupId: null,
      chatKeys: [...view.selected],
    });
  };
  control<HTMLButtonElement>('#merge-groups').onclick = () => {
    const targetId = view.selectedGroups[0];
    if (targetId)
      void act({
        action: 'merge-groups',
        ids: [...view.selectedGroups],
        targetId,
      });
  };
  wireChatDrag(view, act);
}

/** Dragging transports an explicit selection; drops invoke the same server move as the keyboard controls. */
function wireChatDrag(
  view: BrowserView,
  act: (request: Request, trigger?: 'command' | 'drag-drop') => Promise<void>,
): void {
  document.addEventListener('dragstart', (event) => {
    const row =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-chat-key]')
        : null;
    const key = row?.dataset.chatKey;
    if (!key || view.busy || !event.dataTransfer) return;
    const keys = view.selected.includes(key) ? view.selected : [key];
    event.dataTransfer.setData(
      'application/x-command-central-chats',
      JSON.stringify(keys),
    );
    event.dataTransfer.effectAllowed = 'move';
    document.documentElement.dataset.interacting = 'chat-drag';
  });
  document.addEventListener('dragend', () => {
    if (document.documentElement.dataset.interacting === 'chat-drag')
      delete document.documentElement.dataset.interacting;
  });
  document.addEventListener('dragover', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-drop-family]')
    )
      event.preventDefault();
  });
  document.addEventListener('drop', (event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-drop-family]')
        : null;
    const id = target?.dataset.dropFamily;
    if (!id || view.busy) return;
    event.preventDefault();
    try {
      const keys: unknown = JSON.parse(
        event.dataTransfer?.getData('application/x-command-central-chats') ??
          'null',
      );
      if (
        Array.isArray(keys) &&
        keys.length &&
        keys.every((key) => typeof key === 'string')
      )
        void act(
          {
            action: 'move-chats',
            groupId: id === '__unassigned__' ? null : id,
            chatKeys: keys,
          },
          'drag-drop',
        );
    } catch {
      /* External drops do not form a chat selection. */
    }
  });
}
