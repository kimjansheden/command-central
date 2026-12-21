import type { Request } from '../types';
import type { BrowserView } from './render';
import { clampFamilySelection } from '../shared/familySelection';
import { api } from './transport';

const remembered = new Map<string, string[]>();
let pending = Promise.resolve();
let activeScope = '';

/** A stable scope distinguishes each family, combined family view and the two built-in views. */
function selectionScope(view: BrowserView): string {
  if (view.search.trim()) return '[""]';
  return JSON.stringify(
    view.selectedGroups.length
      ? [...view.selectedGroups].sort()
      : [view.groupId],
  );
}

/** Only currently inventoried members can become recipients or native action targets; stale source failures retain their merged rows. */
function knownSelection(view: BrowserView, keys: readonly string[]): string[] {
  const known = new Set(view.snapshot?.chats.map((chat) => chat.key));
  return clampFamilySelection(
    view.snapshot?.groups ?? [],
    selectionScope(view),
    keys,
  ).filter((key) => known.has(key));
}

/** Explicit saved empty selections stay empty; a family's first visit defaults to its members. */
export function restoreSelection(view: BrowserView): void {
  const scope = selectionScope(view);
  const saved =
    remembered.get(scope) ?? view.snapshot?.familySelections?.[scope];
  view.selected = knownSelection(
    view,
    saved ?? [
      ...new Set(
        (view.snapshot?.groups ?? [])
          .filter((group) => view.selectedGroups.includes(group.id))
          .flatMap((group) => group.chatKeys),
      ),
    ],
  );
  activeScope = scope;
  remembered.set(scope, [...view.selected]);
}

/** Reconciles a live view after navigation or a snapshot so removed/moved chats cannot survive as hidden action targets. */
export function reconcileSelection(view: BrowserView): void {
  if (activeScope !== selectionScope(view)) return restoreSelection(view);
  view.selected = knownSelection(view, view.selected);
  remembered.set(activeScope, [...view.selected]);
}

/** Writes each exact selection in order without blocking clicks or invoking any message action. */
export function rememberSelection(view: BrowserView): Promise<void> {
  const scope = selectionScope(view);
  view.selected = knownSelection(view, view.selected);
  const chatKeys = [...view.selected];
  remembered.set(scope, chatKeys);
  const request: Request = { action: 'set-family-selection', scope, chatKeys };
  pending = pending
    .catch(() => undefined)
    .then(async () => {
      const response = await api('api/action', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new Error('Selection could not be saved');
    });
  return pending;
}
