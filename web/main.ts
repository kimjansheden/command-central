import { updateProviderProjects } from './providerConsole';
import type { Request } from '../types';
import { wireOrders } from './orders';
import { wireBackToTop, wireRegisterPathCopy } from './pageTools';
import { initialView, isSnapshot, mergeSnapshot } from '../shared/view';
import { control } from './dom';
import {
  renderDashboard,
  renderDeleteFamilies,
  selectedFamilyIds,
  type BrowserView,
} from './render';
import { filteredChats } from './chatFilter';
import { wireFamilyGestures } from './families';
import { wireChatCreation, type ActionResult } from './newChat';
import { wireFamilyLayout } from './familyLayout';
import { wireColumnResize } from './columnResize';
import { keepLayoutChoice, wireWorkspaceLayout } from './workspaceLayout';
import {
  rememberSelection,
  restoreSelection,
  reconcileSelection,
} from './selection';
import { wireTags, completeTagEdit } from './tags';
import { refreshReader, renderReader, wireReader } from './reader';
import {
  setHiddenStatuses,
  STATUS_LABELS,
  storedHiddenStatuses,
  wireStatusFilter,
} from './statusFilter';
import { restoreSearchScope, wireLiveSearch } from './search';
import { wireChatOpening } from './openChat';
import { wireChatCopying } from './copyChat';
import { wireBulkRename } from './bulkRename';
import { renderBulkActions, wireBulkLifecycle } from './bulkLifecycle';
import { entranceRefusal, PhoneRefused, wirePhoneAccess } from './phoneAccess';
import { wireDeviceAccess } from './deviceAccess';
import { wireAppUpdate } from './appUpdate';
import { wireBackButton } from './backButton';
import { api, nativeBridge } from './transport';

const view: BrowserView = {
  ...structuredClone(initialView),
  search: '',
  source: '',
  online: false,
  selectedGroups: [],
  selectedTags: [],
  tagDrafts: {},
  tagQuery: null,
  tagError: '',
  hiddenStatuses: storedHiddenStatuses(),
};
let reading = false;
// The app shows the phone's layout from the start, also when the computer cannot be reached.
if (nativeBridge()) document.body.classList.add('remote');

/** As in style.css, where the list becomes cards. */
const PHONE_SCREEN = '(max-width: 720px), (max-height: 500px)';

/** Said until the next refresh; the receipts keep the results. */
const SENT = 'Resultatet per mottagare finns i leveranskvittona.';
const REFRESH_FAILED =
  'Kunde inte uppdatera. Tidigare data behålls. Kontrollera att webbservern körs och försök igen.';
/** The server reads the list between its actions, and one of them, such as another client's send, can take minutes. */
const LIST_LATE =
  'Datorn svarar, men listan kunde inte läsas. Datorn kan vara upptagen med en annan begäran. Sidan försöker igen av sig själv.';
class ListLate extends Error {}
const SELECTION_NOT_SAVED =
  'Markeringen finns kvar här men kunde inte sparas på servern. Försök markera igen när anslutningen fungerar.';

/** Clears one failure once its cause is gone or tried again; what an action said stays to be read. */
function takeBack(...notices: string[]): void {
  if (notices.includes(view.notice)) view.notice = '';
}

/** What the server says about itself, read whole at once: its own time limit runs out while the list is awaited. */
async function readHealth(): Promise<object> {
  const response = await api('api/health');
  const health: unknown = response.ok ? await response.json() : null;
  if (typeof health !== 'object' || health === null)
    throw new Error('Health unavailable');
  return health;
}

/** Reads the shared server state; polling never invokes a message action. */
async function loadSnapshot(): Promise<void> {
  const [response, health] = await Promise.all([
    api('api/snapshot').catch(() => undefined),
    readHealth(),
  ]);
  // The phone's entrance does not reveal where the data lives on the computer.
  // Its layout applies before the phone is unlocked, behind the access dialog too.
  const remote = 'remote' in health && health.remote === true;
  document.body.classList.toggle('remote', remote);
  if (!response) throw new ListLate();
  const refusal = entranceRefusal(response);
  if (refusal) throw new PhoneRefused(refusal);
  if (!response.ok) throw new Error('Snapshot failed');
  if (!remote) {
    if (
      !('dataDirectory' in health) ||
      typeof health.dataDirectory !== 'string'
    )
      throw new Error('Data directory unavailable');
    control('#data-directory').textContent = health.dataDirectory;
    if (
      'orderRegisterDirectory' in health &&
      typeof health.orderRegisterDirectory === 'string'
    )
      control('#register-directory').textContent =
        health.orderRegisterDirectory;
  }
  // Compare against the loaded HTML, not the first poll: the server can restart before that poll.
  const loadedBuild = document.querySelector<HTMLMetaElement>(
    'meta[name="command-central-build"]',
  )?.content;
  control('#client-update').hidden = !(
    loadedBuild &&
    'buildId' in health &&
    typeof health.buildId === 'string' &&
    health.buildId !== loadedBuild
  );
  const value: unknown = await response.json();
  if (!isSnapshot(value)) throw new Error('Invalid snapshot');
  const firstRead = view.snapshot === null;
  view.snapshot = mergeSnapshot(view.snapshot, value);
  updateProviderProjects(value.projects ?? [], value.providerStarts);
  if (firstRead) {
    restoreSelection(view);
    restoreSearchScope(view);
  }
  view.online = true;
  refreshSearch();
}

/** Prevents overlapping browser reads while keeping the last good data through errors. */
async function refresh(): Promise<void> {
  if (
    reading ||
    view.busy ||
    document.documentElement.dataset.interacting ||
    // Over an open form, only a refresh finds that the phone is let in again and closes the access dialog.
    (!document.querySelector('#pair-dialog[open]') &&
      document.querySelector(
        '#create-dialog[open], #rename-dialog[open], #lifecycle-dialog[open]',
      ))
  )
    return;
  reading = true;
  try {
    await loadSnapshot();
    takeBack(REFRESH_FAILED, LIST_LATE, SENT);
    phone.close();
    refreshReader(view);
    appUpdate.check();
  } catch (error) {
    view.online = false;
    takeBack(REFRESH_FAILED, LIST_LATE);
    if (error instanceof PhoneRefused) phone.show();
    else view.notice ||= error instanceof ListLate ? LIST_LATE : REFRESH_FAILED;
  } finally {
    reading = false;
    render();
  }
}

/** What came of an action that the phone's entrance refused. An earlier try at the same start may have gone through. */
const notDone = (action: Request['action']) =>
  ['send', 'create-chat'].includes(action)
    ? 'Inget skickades.'
    : 'Inget ändrades.';

/**
 * Executes one explicit click without automatic retries; ambiguous delivery stays visible as uncertainty.
 * Says what became of it.
 */
async function perform(
  request: Request,
  trigger: 'command' | 'drag-drop' = 'command',
): Promise<ActionResult> {
  const result: ActionResult = { answered: false };
  if (view.busy) return result;
  view.busy = true;
  view.notice = '';
  render();
  try {
    const response = await api('api/action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Command-Central-Client': 'dashboard',
        'X-Command-Central-Trigger': trigger,
      },
      body: JSON.stringify(request),
    });
    const refusal = entranceRefusal(response);
    if (refusal) {
      result.refused = true;
      view.notice = `${refusal} ${notDone(request.action)}`;
      phone.show();
      return result;
    }
    if (response.status === 422) {
      // Refused before anything was done, for a reason the operator can act on.
      view.notice = ((await response.json()) as { error: string }).error;
      result.answered = true;
      return result;
    }
    if (!response.ok) throw new Error('Action failed');
    const outcome = (await response.json()) as {
      state?: string;
      note?: string;
    };
    result.answered = true;
    result.state = outcome.state;
    await loadSnapshot().catch((error: unknown) => {
      // What became of a new chat is known, whether or not the list can be read again.
      if (request.action !== 'create-chat') throw error;
    });
    completeTagEdit(view, request);
    if (request.action === 'save-group') {
      view.groupId = request.group.id;
      view.selectedGroups = [request.group.id];
      control<HTMLSelectElement>('#move-target').value = request.group.id;
    }
    if (
      request.action === 'delete-group' ||
      request.action === 'delete-groups'
    ) {
      view.groupId = '';
      view.groupName = '';
      view.selectedGroups = [];
      control<HTMLInputElement>('#group-name').value = '';
    }
    if (request.action === 'merge-groups') {
      view.groupId = request.targetId;
      view.selectedGroups = [request.targetId];
      view.groupName =
        view.snapshot?.groups.find((group) => group.id === request.targetId)
          ?.name ?? '';
      control<HTMLInputElement>('#group-name').value = view.groupName;
    }
    view.selectedGroups = view.selectedGroups.filter((id) =>
      view.snapshot?.groups.some((group) => group.id === id),
    );
    view.notice =
      request.action === 'send'
        ? SENT
        : request.action === 'create-chat'
          ? outcome.state === 'created'
            ? `Chatten har skapats hos vald provider.${outcome.note ? ` ${outcome.note}` : ''}`
            : (outcome.note ??
              'Skapandet kunde inte bekräftas. Kontrollera providerappen innan du försöker igen.')
          : '';
  } catch {
    view.notice =
      request.action === 'send'
        ? 'Sändningens utfall är inte bekräftat. Uppdatera och kontrollera kvittona innan du skickar igen.'
        : 'Begäran kunde inte bekräftas. Uppdatera för att läsa aktuell status.';
  } finally {
    view.busy = false;
    render();
  }
  return result;
}

/** The form of `perform` for callers that only need it to finish. */
async function act(
  request: Request,
  trigger: 'command' | 'drag-drop' = 'command',
): Promise<void> {
  await perform(request, trigger);
}

/** Rebuilds metadata rows while returning keyboard focus to the same action when it still exists. */
function render(): void {
  if (document.documentElement.dataset.interacting?.endsWith('-drag')) return;
  if (view.snapshot) reconcileSelection(view);
  const active =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const action = active?.dataset.action;
  const key = active?.dataset.key;
  renderDashboard(view);
  renderBulkActions(view);
  renderReader(view);
  if (action && key)
    document
      .querySelector<HTMLElement>(
        `[data-action="${CSS.escape(action)}"][data-key="${CSS.escape(key)}"]`,
      )
      ?.focus({ preventScroll: true });
}

/** The family last clicked without Shift; Shift-click selects the visible range from it. */
let anchorGroup = '';

/** Real families between two entries, in the order the family list shows them. */
function groupRange(from: string, to: string): string[] {
  const ids = [
    ...document.querySelectorAll<HTMLElement>('[data-action="group"]'),
  ]
    .map((button) => button.dataset.key ?? '')
    .filter((id) => view.snapshot?.groups.some((group) => group.id === id));
  const a = ids.indexOf(from);
  const b = ids.indexOf(to);
  return a < 0 || b < 0 ? [to] : ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Going back to every conversation ends a search, so the list shows the latest chats again. */
function clearSearch(): void {
  const input = control<HTMLInputElement>('#search');
  if (!input.value) return;
  input.value = '';
  input.dispatchEvent(new Event('input'));
}

/**
 * Group selection names the exact members for group messaging; project filters never alter that selection.
 * A family chosen during a search keeps the search, as the destination for adding its results.
 */
function selectGroup(id: string, multiple = false, range = false): void {
  if (!id && !multiple && !range) clearSearch();
  if (range && anchorGroup && id) {
    const ids = groupRange(anchorGroup, id);
    view.selectedGroups = multiple
      ? [...new Set([...view.selectedGroups, ...ids])]
      : ids;
    view.groupId = id;
  } else {
    anchorGroup = id;
    if (
      !multiple &&
      id &&
      view.selectedGroups.length === 1 &&
      view.selectedGroups[0] === id
    )
      id = '';
    const group = view.snapshot?.groups.find((item) => item.id === id);
    view.selectedGroups = multiple
      ? view.selectedGroups.includes(id)
        ? view.selectedGroups.filter((key) => key !== id)
        : [...view.selectedGroups, id]
      : group
        ? [id]
        : [];
    view.groupId = multiple ? (view.selectedGroups.at(-1) ?? '') : id;
  }
  view.groupName =
    view.snapshot?.groups.find((item) => item.id === view.groupId)?.name ?? '';
  restoreSelection(view);
  view.page = 0;
  control<HTMLInputElement>('#group-name').value = view.groupName;
  control<HTMLSelectElement>('#move-target').value = view.groupId;
  render();
}

/** "Välj flera" gives a tap what Ctrl gives a click; the entries that are no families still open alone. */
function addsFamily(id: string): boolean {
  return (
    control('#select-several').getAttribute('aria-pressed') === 'true' &&
    !!view.snapshot?.groups.some((group) => group.id === id)
  );
}

/** Overview counts span the entire snapshot; their shortcuts reset narrowing filters to show those same chats. */
function showOverviewStatus(status: string): void {
  if (view.busy) return;
  selectGroup('');
  view.project = view.source = '';
  view.tagQuery = null;
  view.tagError = '';
  control<HTMLSelectElement>('#project').value = '';
  control<HTMLSelectElement>('#source').value = '';
  control<HTMLInputElement>('#tag-query').value = '';
  setHiddenStatuses(
    view,
    status === 'all'
      ? []
      : Object.keys(STATUS_LABELS).filter((key) => key !== status),
  );
  control<HTMLDetailsElement>('#status-filter').open = false;
  render();
  control('#list-heading').scrollIntoView({ block: 'nearest' });
}

/** Selection persistence is separate from explicit message and membership actions. */
function selectionChanged(): void {
  takeBack(SELECTION_NOT_SAVED);
  render();
  void rememberSelection(view).catch(() => {
    view.notice = SELECTION_NOT_SAVED;
    render();
  });
}

/** Builds personal-group edits from current fields and selected source-qualified ids. */
function saveGroup(create: boolean): void {
  if (!create) {
    void act({
      action: 'rename-group',
      id: view.groupId,
      name: view.groupName.trim(),
    });
    return;
  }
  void act({
    action: 'save-group',
    group: {
      id: create ? `personal:${crypto.randomUUID()}` : view.groupId,
      name: view.groupName.trim(),
      chatKeys: [...view.selected],
    },
  });
}

/** Handles only explicit row and group gestures; incoming source activity has no action path. */
document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  // The title is the largest thing to tap in a phone's row, so there it opens the chat like Läs.
  if (
    event.target.closest('#chats .chat-title') &&
    matchMedia(PHONE_SCREEN).matches
  )
    event.target
      .closest('tr')
      ?.querySelector<HTMLButtonElement>('[data-action="read"]')
      ?.click();
  const target = event.target.closest<HTMLElement>('[data-action]');
  if (!target) return;
  const key = target.dataset.key ?? '';
  if (target.dataset.action === 'group')
    selectGroup(
      key,
      event.ctrlKey || event.metaKey || addsFamily(key),
      event.shiftKey,
    );
  if (target.dataset.action === 'toggle') {
    view.selected = view.selected.includes(key)
      ? view.selected.filter((item) => item !== key)
      : [...view.selected, key];
    selectionChanged();
  }
  if (target.dataset.action === 'add-to-family')
    void act({ action: 'move-chats', groupId: view.groupId, chatKeys: [key] });
});
control<HTMLButtonElement>('#add-search-selection').onclick = () => {
  const family = view.snapshot?.groups.find(
    (group) => group.id === view.groupId,
  );
  if (family)
    void act({
      action: 'move-chats',
      groupId: family.id,
      chatKeys: view.selected.filter((key) => !family.chatKeys.includes(key)),
    });
};

control<HTMLButtonElement>('#refresh').onclick = () => {
  // Asking for the current state is also being done with the last action's result.
  view.notice = '';
  render();
  void refresh();
};
control<HTMLButtonElement>('#clear-selection').onclick = () => {
  view.selected = [];
  selectionChanged();
};
control<HTMLButtonElement>('#select-all').onclick = () => {
  view.selected = [
    ...new Set([
      ...view.selected,
      ...filteredChats(view).map((chat) => chat.key),
    ]),
  ];
  selectionChanged();
};
control<HTMLButtonElement>('#select-several').onclick = (event) => {
  const toggle = event.currentTarget as HTMLButtonElement;
  toggle.setAttribute(
    'aria-pressed',
    String(toggle.getAttribute('aria-pressed') !== 'true'),
  );
};
control<HTMLSelectElement>('#move-target').onchange = render;
control<HTMLSelectElement>('#project').onchange = (event) => {
  view.project = (event.target as HTMLSelectElement).value;
  view.page = 0;
  render();
};
control<HTMLSelectElement>('#source').onchange = (event) => {
  view.source = (event.target as HTMLSelectElement).value;
  view.page = 0;
  render();
};
control<HTMLSelectElement>('#page').onchange = (event) => {
  view.page = Number((event.target as HTMLSelectElement).value);
  render();
};
control<HTMLInputElement>('#group-name').oninput = (event) => {
  view.groupName = (event.target as HTMLInputElement).value;
  render();
};
control<HTMLInputElement>('#group-name').onkeydown = (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.repeat) return;
  event.preventDefault();
  if (view.busy || !view.groupName.trim()) return;
  const exists = view.snapshot?.groups.some(
    (group) => group.id === view.groupId,
  );
  saveGroup(!exists);
};
control<HTMLInputElement>('#search').onkeydown = (event) => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  void refresh();
};
control<HTMLTextAreaElement>('#message').oninput = (event) => {
  view.message = (event.target as HTMLTextAreaElement).value;
  render();
};
control<HTMLButtonElement>('#create-group').onclick = () => saveGroup(true);
control<HTMLButtonElement>('#save-group').onclick = () => saveGroup(false);
const deleteGroup = control<HTMLButtonElement>('#delete-group');
/** The first press asks and the second deletes; leaving the button takes the question back. */
deleteGroup.onclick = ({ detail }) => {
  // The second half of a double click answers nothing.
  if (view.confirmsDelete && detail > 1) return;
  view.confirmsDelete = !view.confirmsDelete;
  if (view.confirmsDelete) renderDeleteFamilies(view);
  else void act({ action: 'delete-groups', ids: selectedFamilyIds(view) });
};
// Nor does a held Enter.
deleteGroup.onkeydown = (event) => {
  if (event.repeat) event.preventDefault();
};
deleteGroup.onblur = () => {
  view.confirmsDelete = false;
  // Only the button: drawing the lists again would take away the row that is being pressed.
  renderDeleteFamilies(view);
};
// This click is the only path to a send request. Enter in the textarea stays a newline.
control<HTMLButtonElement>('#send').onclick = () => {
  void act({
    action: 'send',
    requestId: crypto.randomUUID(),
    chatKeys: [...view.selected],
    message: view.message,
  });
};
window.setInterval(() => {
  if (!document.hidden) void refresh();
}, 30000);
wireFamilyGestures(view, act);
wireChatCreation(view, perform);
/** Reads the snapshot again after a change made outside `act`, or one the server completed later. */
const reload = async (): Promise<void> => {
  await loadSnapshot();
  render();
};
wireBulkRename(view, reload);
wireBulkLifecycle(view, reload);
wireFamilyLayout(view, act);
wireWorkspaceLayout(view, act);
wireColumnResize();
wireTags(view, act, render);
wireReader(view, act, reload);
wireChatOpening(view, render);
wireChatCopying();
wireOrders();
wireRegisterPathCopy();
wireBackToTop();
wireStatusFilter(view, render);
for (const button of document.querySelectorAll<HTMLButtonElement>(
  '[data-overview-status]',
))
  button.onclick = () => showOverviewStatus(button.dataset.overviewStatus!);
const refreshSearch = wireLiveSearch(view, render, (searchMessages) => {
  keepLayoutChoice('searchMessages', searchMessages, view, act);
});
const phone = wirePhoneAccess(() => void refresh());
const appUpdate = wireAppUpdate();
wireBackButton();
void wireDeviceAccess();
window.addEventListener('focus', () => {
  void refresh();
});
render();
void refresh();
