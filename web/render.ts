import { extraSource } from '../shared/extraSources';
import { usageSummary } from './threadUsage';
import type { Chat, Group, Snapshot, View } from '../types';
import { control, text } from './dom';
import { opensInReader, readerButton, renderOpenButton } from './openChat';
import { chatCopyButton } from './copyChat';
import { renderWorkspaceLayout } from './workspaceLayout';
import { chatTagCell, renderTagManager } from './tags';
import { chatHistoryCell } from './familyHistory';
import { deliveryLabel } from './delivery';
import { messageTooLong } from './messageLimit';
import { renderStatusFilter, STATUS_LABELS, statusKey } from './statusFilter';
import type { TagQuery } from '../shared/tagQuery';
import { filteredChats } from './chatFilter';
import { providerName } from '../shared/provider';

export type BrowserView = View & {
  search: string;
  source: string;
  online: boolean;
  selectedGroups: string[];
  selectedTags: string[];
  tagDrafts: Record<string, string>;
  tagQuery: TagQuery;
  tagError: string;
  /** Statuses whose chats the list leaves out. */
  hiddenStatuses: string[];
  searchMatches?: Record<string, string>;
  /** Message hits found by meaning only. */
  semanticMatches?: Record<string, true>;
  searchMessages?: boolean;
  openingKeys?: Set<string>;
  /** "Ta bort" was pressed once for the selected families and now asks for its confirmation. */
  confirmsDelete?: boolean;
};
export const PAGE_SIZE = 30;

/** Real families in the selection; the all-conversations entry and the unassigned view are never deletable. */
export function selectedFamilyIds(view: BrowserView): string[] {
  return view.selectedGroups.filter((id) =>
    view.snapshot?.groups.some((group) => group.id === id),
  );
}

/** Renders a new snapshot without replacing the text fields that may hold an unsent draft. */
export function renderDashboard(view: BrowserView): void {
  renderWorkspaceLayout(view.snapshot?.dashboardLayout, view.busy);
  renderOverview(view);
  renderSources(view.snapshot);
  renderGroups(view);
  renderStatusFilter(view);
  renderChats(view);
  renderSearchFamilyAction(view);
  renderRecipients(view);
  renderReceipts(view);
  renderTagManager(view);
  const notice = control('#notice');
  notice.textContent = view.notice;
  notice.hidden = !view.notice;
  control<HTMLButtonElement>('#refresh').disabled = view.busy;
  control<HTMLButtonElement>('#new-chat').disabled =
    view.busy || view.snapshot === null;
  control<HTMLButtonElement>('#ado-account').disabled = view.busy;
  control<HTMLInputElement>('#wrap-titles').disabled = view.busy;
  const personal = !!view.snapshot?.groups.some(
    (group) => group.id === view.groupId,
  );
  control<HTMLButtonElement>('#create-group').disabled =
    view.busy || !view.groupName.trim();
  control<HTMLButtonElement>('#save-group').disabled =
    view.busy || !personal || !view.groupName.trim();
  renderDeleteFamilies(view);
  control<HTMLButtonElement>('#merge-groups').disabled =
    view.busy || view.selectedGroups.length < 2;
  control<HTMLButtonElement>('#move-chats').disabled =
    view.busy ||
    !view.selected.length ||
    !control<HTMLSelectElement>('#move-target').value;
  control<HTMLButtonElement>('#unassign-chats').disabled =
    view.busy || !view.selected.length;
}

/** Deleting asks twice: the button turns into its own confirmation, which names what goes. */
export function renderDeleteFamilies(view: BrowserView): void {
  const ids = selectedFamilyIds(view);
  if (!ids.length) view.confirmsDelete = false;
  const button = control<HTMLButtonElement>('#delete-group');
  button.disabled = view.busy || !ids.length;
  button.classList.toggle('quiet', !view.confirmsDelete);
  if (!view.confirmsDelete) {
    button.textContent = ids.length > 1 ? `Ta bort (${ids.length})` : 'Ta bort';
    button.removeAttribute('aria-label');
    return;
  }
  const name = view.snapshot?.groups.find((group) => group.id === ids[0])?.name;
  button.textContent = 'Bekräfta';
  button.setAttribute(
    'aria-label',
    `Bekräfta borttagning av ${ids.length > 1 ? `${ids.length} familjer` : name}`,
  );
}

/** Counts are unknown until every source has at least one successful read; stale totals stay labelled. */
function renderOverview(view: BrowserView): void {
  const snapshot = view.snapshot;
  const known = snapshot?.sources.every(
    (source) => source.ok || source.readAtMs !== null,
  );
  const chats = (snapshot?.chats ?? []).filter((chat) => !chat.archived);
  control('#metric-total').textContent = known ? String(chats.length) : '—';
  control('#metric-working').textContent = known
    ? String(chats.filter((chat) => chat.status === 'working').length)
    : '—';
  control('#metric-waiting').textContent = known
    ? String(chats.filter((chat) => chat.status === 'waiting').length)
    : '—';
  control('#metric-selected').textContent = String(view.selected.length);
  control('#connection').textContent = view.busy
    ? 'Läser eller utför begäran…'
    : view.online && snapshot
      ? `Avläst ${stamp(snapshot.readAtMs)}`
      : 'Inväntar servern';
  control('#connection').dataset.connected = String(view.online);
}

/** Displays each provider's read status and last good timestamp independently of totals. */
function renderSources(snapshot: Snapshot | null): void {
  const sources = control('#sources');
  sources.replaceChildren();
  for (const source of snapshot?.sources ?? []) {
    // Sessions started here have a row only when there are any, or when they cannot be read.
    if (
      source.source === 'claude-cli' &&
      source.ok &&
      !snapshot?.chats.some((chat) => chat.source === 'claude-cli')
    )
      continue;
    const row = text(
      'div',
      // Both kinds of Claude chat have a row of their own here, so their names differ.
      source.source === 'claude-cli'
        ? 'Claude Code'
        : providerName(source.source),
    );
    row.className = 'source';
    const status = text('span', source.ok ? 'Läst' : 'Oläsbar');
    status.className = source.ok ? 'ok' : 'warning';
    status.append(
      text(
        'small',
        source.readAtMs === null ? 'Aldrig läst' : stamp(source.readAtMs),
      ),
    );
    row.append(status);
    sources.append(row);
  }
}

/** The server orders named families and keeps pinned entries ahead of other families. */
function renderGroups(view: BrowserView): void {
  const groups = control('#groups');
  groups.replaceChildren();
  const all = [
    { id: '', name: 'Alla konversationer', chatKeys: [] },
    {
      id: '__unassigned__',
      name: 'Utan familj',
      chatKeys: (view.snapshot?.chats ?? [])
        .filter(
          (chat) =>
            !view.snapshot?.groups.some((group) =>
              group.chatKeys.includes(chat.key),
            ),
        )
        .map((chat) => chat.key),
    },
    ...(view.snapshot?.groups ?? []),
  ];
  for (const group of all) groups.append(familyEntry(view, group));
  control('#group-count').textContent = String(
    view.snapshot?.groups.length ?? 0,
  );
  const sort = view.snapshot?.familySort ?? { by: 'manual', direction: 'asc' };
  control<HTMLSelectElement>('#family-sort').value = sort.by;
  const direction = control<HTMLButtonElement>('#family-direction');
  direction.textContent = sort.direction === 'asc' ? '↑' : '↓';
  direction.setAttribute(
    'aria-label',
    sort.direction === 'asc'
      ? 'Byt till fallande ordning'
      : 'Byt till stigande ordning',
  );
  direction.title =
    sort.direction === 'asc' ? 'Stigande ordning' : 'Fallande ordning';
  direction.disabled = view.busy;
  direction.hidden = sort.by === 'manual';
  renderDestinations(view);
}

/** Family selection and chat drop targets stay distinct from pinning and manual ordering controls. */
function familyEntry(view: BrowserView, group: Group): HTMLElement {
  const row = text('div', '');
  row.className = 'family-item';
  const actual = view.snapshot?.groups.some((item) => item.id === group.id);
  if (actual) {
    row.dataset.familyId = group.id;
    row.dataset.dropFamily = group.id;
    row.dataset.pinned = String(!!group.pinned);
    row.draggable = !view.busy;
  }
  const button = text('button', '');
  button.type = 'button';
  button.className = 'group';
  button.dataset.action = 'group';
  button.dataset.key = group.id;
  button.title = group.name;
  button.setAttribute(
    'aria-pressed',
    String(view.selectedGroups.includes(group.id)),
  );
  button.setAttribute('aria-current', String(view.groupId === group.id));
  if (group.id) button.dataset.dropFamily = group.id;
  button.append(text('span', group.name));
  const count = text('span', String(listedCount(view, group)));
  count.className = 'count';
  button.append(count);
  row.append(button);
  if (actual) row.append(familyPin(view, group));
  return row;
}

/**
 * Counts the family's chats that the list can show. A family keeps members the
 * sources no longer list, such as archived chats, so they return if restored.
 */
function listedCount(view: BrowserView, group: Group): number {
  const chats = (view.snapshot?.chats ?? []).filter((chat) => !chat.archived);
  if (!group.id) return chats.length;
  const members = new Set(group.chatKeys);
  return chats.filter((chat) => members.has(chat.key)).length;
}

/** The pin is a separate focusable button inside the family card. */
function familyPin(view: BrowserView, group: Group): HTMLElement {
  const button = text('button', group.pinned ? '★' : '☆');
  const label = `${group.pinned ? 'Lossa' : 'Fäst'} ${group.name}`;
  button.type = 'button';
  button.className = 'quiet family-pin';
  button.dataset.action = 'pin';
  button.dataset.key = group.id;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-pressed', String(!!group.pinned));
  button.title = label;
  button.disabled = view.busy;
  return button;
}

/** Project and family destinations are rebuilt from server data while retaining explicit user choices. */
function renderDestinations(view: BrowserView): void {
  const projects = control<HTMLSelectElement>('#project');
  const values = [
    ...new Set(view.snapshot?.chats.map((chat) => chat.project) ?? []),
  ].sort();
  projects.replaceChildren(
    new Option('Alla projekt', ''),
    ...values.map((value) => new Option(value, value)),
  );
  projects.value = view.project;
  for (const selector of ['#move-target', '#new-family']) {
    const select = control<HTMLSelectElement>(selector);
    const value = select.value;
    select.replaceChildren(
      new Option('Välj familj', ''),
      ...(view.snapshot?.groups ?? []).map(
        (group) => new Option(group.name, group.id),
      ),
    );
    select.value = value;
    if (!select.value && selector === '#move-target')
      select.value = view.groupId;
    // Neither a removed family nor "Utan familj" is a destination; the list then says to choose one.
    if (!select.value) select.value = '';
  }
}

/** Rows contain metadata and explicit action buttons; no deep-link string is used as browser markup. */
function chatRow(view: BrowserView, chat: Chat): HTMLTableRowElement {
  const row = text('tr', '');
  row.className = view.selected.includes(chat.key) ? 'selected' : '';
  row.draggable = !view.busy;
  row.dataset.chatKey = chat.key;
  const checkbox = text('input', '');
  checkbox.type = 'checkbox';
  checkbox.checked = view.selected.includes(chat.key);
  checkbox.dataset.action = 'toggle';
  checkbox.dataset.key = chat.key;
  checkbox.setAttribute('aria-label', `Markera ${chat.title}`);
  const mark = text('td', '');
  mark.append(checkbox);
  row.append(mark);
  const title = text('td', '');
  const heading = text('span', chat.title);
  heading.className = 'chat-title';
  heading.title = chat.title;
  title.append(heading);
  const project = text('div', `${providerName(chat.source)} · ${chat.project}`);
  project.className = 'chat-project';
  title.append(project);
  title.append(...usageSummary(chat));
  title.append(...searchPreview(view, chat.key));
  const family = view.snapshot?.groups.find((group) =>
    group.chatKeys.includes(chat.key),
  );
  const membership = text(
    'span',
    family ? `Familj: ${family.name}` : 'Utan familj',
  );
  membership.className = family ? 'chat-family' : 'chat-family unassigned';
  membership.title = membership.textContent ?? '';
  title.append(membership);
  row.append(title);
  row.append(chatTagCell(view, chat));
  row.append(chatHistoryCell(chat.key, view.snapshot?.familyHistory));
  const status = text('td', '');
  const badge = text('span', STATUS_LABELS[statusKey(chat.status)] ?? '');
  badge.className = `badge ${chat.status}`;
  status.append(badge);
  if (chat.status === 'limited') status.append(limitNote(chat));
  const stale =
    view.snapshot?.sources.find((source) => source.source === chat.source)
      ?.ok === false;
  if (stale) {
    const warning = text('small', 'Tidigare data');
    warning.className = 'stale';
    status.append(warning);
  }
  row.append(status);
  const activity = text('td', stamp(chat.touchedAtMs));
  activity.className = 'activity';
  row.append(activity);
  row.append(chatActions(view, chat));
  return row;
}

/** One content excerpt for an indexed hit; clearing search removes the excerpt. */
function searchPreview(view: BrowserView, key: string): HTMLElement[] {
  const snippet = view.searchMatches?.[key];
  if (!view.search.trim() || !snippet) return [];
  const preview = text('div', snippet);
  preview.className = 'search-snippet';
  if (view.semanticMatches?.[key]) {
    const label = text('span', 'Liknande innehåll · ');
    label.className = 'search-semantic';
    preview.prepend(label);
  }
  return [preview];
}

/** Keeps opening a provider and saving family membership as distinct, explicitly labelled actions. */
function sessionButton(chat: Chat) {
  const button = text('button', 'Agentverktyg');
  button.type = 'button';
  button.className = 'open';
  button.setAttribute('aria-label', 'Agentverktyg för ' + chat.title);
  button.onclick = () =>
    document
      .querySelector('#provider-console')
      ?.dispatchEvent(new CustomEvent('provider-session', { detail: chat }));
  return button;
}
function chatActions(view: BrowserView, chat: Chat): HTMLTableCellElement {
  const action = text('td', '');
  const copy = chatCopyButton(chat);
  if (copy) action.append(copy);
  const open = text('button', 'Öppna');
  open.type = 'button';
  open.className = 'open';
  open.dataset.action = 'open';
  open.dataset.key = chat.key;
  open.setAttribute('aria-label', `Öppna ${chat.title}`);
  const read = readerButton(chat.key, 'Läs');
  read.className = 'read';
  read.setAttribute('aria-label', `Läs ${chat.title}`);
  action.append(read);
  if (opensInReader(chat.source)) open.dataset.action = 'read';
  else renderOpenButton(open, chat, view);
  action.append(
    extraSource(chat.source) &&
      !document.querySelector<HTMLButtonElement>('#provider-console')?.hidden
      ? sessionButton(chat)
      : open,
  );
  const family = view.snapshot?.groups.find(
    (group) => group.id === view.groupId,
  );
  if (view.search.trim() && family) {
    const member = family.chatKeys.includes(chat.key);
    // The column is narrow and a family's name can be long, so the text leaves the name out.
    const add = text('button', member ? 'I familjen' : 'Lägg till');
    add.title = member
      ? `I familjen ${family.name}`
      : `Lägg till i ${family.name}`;
    add.setAttribute('aria-label', add.title);
    add.type = 'button';
    add.className = 'add-to-family';
    add.dataset.action = 'add-to-family';
    add.dataset.key = chat.key;
    add.disabled = view.busy || member;
    action.append(add);
  }
  return action;
}

/** Search keeps the selected destination visible and distinguishes selection from saved membership. */
function renderSearchFamilyAction(view: BrowserView): void {
  const family = view.snapshot?.groups.find(
    (group) => group.id === view.groupId,
  );
  const root = control('#search-family-actions');
  root.hidden = !view.search.trim() || !family;
  if (!family) return;
  const added = view.selected.filter((key) => !family.chatKeys.includes(key));
  control('#search-family-label').textContent =
    `Familj: ${family.name} · Markering väljer chattar. Lägg till sparar dem i familjen.`;
  const button = control<HTMLButtonElement>('#add-search-selection');
  button.textContent = `Lägg till ${added.length || 'markerade'} i ${family.name}`;
  button.disabled = view.busy || !added.length;
}

/** Pages the real result set and distinguishes an empty filter from an unreadable source. */
function renderChats(view: BrowserView): void {
  const chats = filteredChats(view);
  const pages = Math.max(1, Math.ceil(chats.length / PAGE_SIZE));
  view.page = Math.min(view.page, pages - 1);
  control('#chats').replaceChildren(
    ...chats
      .slice(view.page * PAGE_SIZE, (view.page + 1) * PAGE_SIZE)
      .map((chat) => chatRow(view, chat)),
  );
  control('#list-heading').textContent = view.search.trim()
    ? 'Sökresultat · alla familjer'
    : (view.snapshot?.groups.find((group) => group.id === view.groupId)?.name ??
      'Alla konversationer');
  const empty = control('#empty');
  empty.hidden = chats.length > 0;
  empty.textContent = view.snapshot?.sources.some((source) => !source.ok)
    ? 'En källa är oläsbar. Tidigare tillgängliga data behålls.'
    : !view.snapshot
      ? 'Läser konversationer från dina lokala källor…'
      : view.hiddenStatuses.length === Object.keys(STATUS_LABELS).length
        ? 'Alla statusar är avmarkerade. Markera minst en status under Status för att visa chattar.'
        : 'Inga konversationer matchar ditt urval.';
  control('#result-count').textContent = view.snapshot
    ? `${chats.length} i detta urval`
    : 'Inväntar första avläsningen';
  const page = control<HTMLSelectElement>('#page');
  page.replaceChildren(
    ...Array.from(
      { length: pages },
      (_, index) => new Option(`${index + 1} av ${pages}`, String(index)),
    ),
  );
  page.value = String(view.page);
}

/** The server refuses a message to more chats than this. */
const RECIPIENT_LIMIT = 100;

/** The recipient list remains visible even when selected chats are outside the active filter. */
function renderRecipients(view: BrowserView): void {
  const excess = view.selected.length - RECIPIENT_LIMIT;
  control('#recipient-count').textContent = !view.selected.length
    ? 'Markera en chatt eller välj en grupp.'
    : `${view.selected.length} markerade mottagare${
        excess > 0
          ? `. Högst ${RECIPIENT_LIMIT} per meddelande: avmarkera ${excess} chatt${excess === 1 ? '' : 'ar'}.`
          : ''
      }`;
  const names = view.selected
    .slice(0, 6)
    .map((key) =>
      text(
        'li',
        view.snapshot?.chats.find((chat) => chat.key === key)?.title ??
          'Chatt saknas i senaste avläsningen',
      ),
    );
  if (view.selected.length > 6)
    names.push(text('li', `+ ${view.selected.length - 6} till`));
  control('#recipients').replaceChildren(...names);
  const tooLong = messageTooLong(view.message);
  const limit = control('#message-limit');
  limit.textContent = tooLong;
  limit.hidden = !tooLong;
  const send = control<HTMLButtonElement>('#send');
  send.disabled =
    view.busy ||
    !view.message.trim() ||
    !!tooLong ||
    !view.selected.length ||
    excess > 0;
  send.textContent = view.busy
    ? 'Begäran pågår…'
    : view.selected.length
      ? `Skicka till ${view.selected.length}`
      : 'Skicka meddelande';
}

/** Only recorded backend outcomes become receipts; no message text or synthetic activity is displayed. */
function renderReceipts(view: BrowserView): void {
  const root = control('#receipts');
  root.replaceChildren();
  const receipts = view.snapshot?.receipts.slice(-5).reverse() ?? [];
  if (!receipts.length)
    root.append(
      text(
        'p',
        view.snapshot
          ? 'Inga leveranskvitton ännu.'
          : 'Inväntar avläsning av kvitton.',
      ),
    );
  for (const receipt of receipts) {
    const details = text('details', '');
    details.className = 'receipt';
    details.open = true;
    details.append(text('summary', `${receipt.results.length} mottagare`));
    for (const result of receipt.results) {
      const name =
        view.snapshot?.chats.find((chat) => chat.key === result.key)?.title ??
        result.key;
      const row = text('p', name);
      row.append(text('br', ''), text('small', deliveryLabel(result)));
      details.append(row);
    }
    root.append(details);
  }
}

/** Says when a usage limit resets, or that it has reset and the chat can be retried. */
function limitNote(chat: Chat): HTMLElement {
  const resetsAt = chat.limitResetsAtMs ?? null;
  const note = text(
    'small',
    resetsAt === null
      ? 'Användningsgränsen nådd'
      : resetsAt > Date.now()
        ? `Återställs ${stamp(resetsAt)}`
        : 'Gränsen återställd, försök igen',
  );
  note.className = 'limit-note';
  return note;
}

/** Uses the browser's local clock presentation for the source-provided epoch timestamp. */
function stamp(value: number): string {
  return new Date(value).toLocaleString('sv-SE', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
