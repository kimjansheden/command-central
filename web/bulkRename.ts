import type { Chat } from '../types';
import {
  renamedTitle,
  titleProblem,
  type RenameRule,
  type RenameChange,
  type RenameReceipt,
} from '../shared/rename';
import type { BrowserView } from './render';
import { control, text } from './dom';
import { renameAction } from './renameApi';
import { wireWorkItems } from './workItems';

// The single dialog freezes selection on open; confirmed results become the base for a later rule.
let selected: Chat[] = [];
let changes: RenameChange[] = [];
let undoChanges: RenameChange[] = [];
let saving = false;
let accountMode = false;

/** Reads literal affixes without trimming their separators; work-item names retain the conversation's own subject. */
function currentRule(): RenameRule | null {
  const kind = control<HTMLSelectElement>('#rename-kind')
    .value as RenameRule['kind'];
  const value = control<HTMLInputElement>('#rename-value').value;
  const find = control<HTMLInputElement>('#rename-find').value;
  if (kind === 'work-item') {
    const id = Number(control<HTMLSelectElement>('#rename-work-item').value);
    return Number.isSafeInteger(id) && id > 0 ? { kind, id } : null;
  }
  if (kind === 'add-prefix' || kind === 'add-suffix')
    return value ? { kind, value } : null;
  if (!find) return null;
  if (kind === 'remove-prefix' || kind === 'remove-suffix')
    return { kind, find };
  return { kind, find, value };
}

/** Writes old/new names as text; source metadata cannot introduce markup in the preview or native result table. */
function previewRows(
  rows: RenameChange[],
  results?: RenameReceipt['results'],
): void {
  const labels = {
    renamed: 'Sparat i providern',
    unchanged: 'Oförändrat',
    conflict: 'Konflikt: uppdatera förhandsvisningen',
    indeterminate: 'Ej bekräftat: kontrollera providern',
  };
  control('#rename-preview').replaceChildren(
    ...rows.map((change, index) => {
      const row = document.createElement('tr');
      const result = results?.[index];
      row.append(
        text('td', change.before),
        text('td', change.after),
        text(
          'td',
          result
            ? labels[result.status]
            : (titleProblem(change.after) ??
                (change.before === change.after ? 'Oförändrat' : 'Ändras')),
        ),
      );
      return row;
    }),
  );
}

/** Computes and validates every output before enabling one explicit save for the frozen selection. */
function renderRenamePreview(): void {
  if (accountMode) return;
  const rule = currentRule();
  changes = rule
    ? selected.map((chat) => ({
        key: chat.key,
        before: chat.title,
        after: renamedTitle(chat.title, rule),
      }))
    : [];
  const invalid = changes.some((row) => titleProblem(row.after));
  const count = changes.filter((row) => row.before !== row.after).length;
  control<HTMLButtonElement>('#apply-rename').disabled =
    saving || !rule || invalid || !count || selected.length > 1000;
  control('#rename-status').textContent =
    selected.length > 1000
      ? 'Välj högst 1 000 konversationer åt gången.'
      : `${selected.length} markerade · ${count} namn ändras${invalid ? ' · Rätta ogiltiga namn före sparande.' : ''}`;
  previewRows(changes);
}

/** Affix fields remain literal; switching to the assigned work-item picker never submits a rename. */
function renderRenameFields(): void {
  const kind = control<HTMLSelectElement>('#rename-kind').value;
  control('#rename-find-field').hidden = ![
    'replace-prefix',
    'replace-suffix',
    'remove-prefix',
    'remove-suffix',
    'replace-text',
  ].includes(kind);
  control('#rename-value-field').hidden = [
    'work-item',
    'remove-prefix',
    'remove-suffix',
  ].includes(kind);
  control('#rename-work-items').hidden = !accountMode && kind !== 'work-item';
  renderRenamePreview();
}

/** The account entry shares the work-item picker and authentication lifecycle without requiring rename targets. */
function openRenameDialog(
  view: BrowserView,
  account: boolean,
  loadItems: () => Promise<void>,
): void {
  if (view.busy) return;
  selected = account
    ? []
    : (view.snapshot?.chats ?? []).filter((chat) =>
        view.selected.includes(chat.key),
      );
  if (!account && !selected.length) return;
  accountMode = account;
  undoChanges = [];
  control('#rename-heading').textContent = account
    ? 'ADO-konto och mina work items'
    : 'Byt namn på markerade konversationer';
  control('#rename-description').textContent = account
    ? 'Logga in med ditt ADO-konto för att läsa dina tilldelade work items.'
    : 'Förhandsgranska namnen och spara sedan i providerapparna. Befintliga work item-prefix ersätts med valt ID.';
  for (const id of [
    '#rename-rule-fields',
    '#rename-preview-section',
    '#rename-status',
    '#undo-rename',
    '#apply-rename',
  ])
    control(id).hidden = account;
  control<HTMLButtonElement>('#undo-rename').disabled = true;
  control<HTMLButtonElement>('#apply-rename').disabled = true;
  renderRenameFields();
  control<HTMLDialogElement>('#rename-dialog').showModal();
  if (
    account ||
    control<HTMLSelectElement>('#rename-kind').value === 'work-item'
  )
    void loadItems();
}

/** Applies a reviewed preview once. Undo names only confirmed successes and uses the same conflict checks as saving. */
async function saveNames(
  view: BrowserView,
  rows: RenameChange[],
  refresh: () => Promise<void>,
): Promise<void> {
  if (saving || !rows.length) return;
  saving = true;
  control<HTMLButtonElement>('#apply-rename').disabled = true;
  control<HTMLButtonElement>('#undo-rename').disabled = true;
  control<HTMLFieldSetElement>('#rename-controls').disabled = true;
  control<HTMLButtonElement>('#close-rename').disabled = true;
  view.busy = true;
  // The last action's result makes way for this one's.
  view.notice = '';
  const status = control('#rename-status');
  status.textContent = 'Sparar namnen i providerapparna…';
  try {
    const receipt = await renameAction<RenameReceipt>({
      action: 'rename-chats',
      requestId: crypto.randomUUID(),
      changes: rows,
    });
    previewRows(rows, receipt.results);
    undoChanges = receipt.results
      .filter((row) => row.status === 'renamed' && !titleProblem(row.before))
      .map((row) => ({ key: row.key, before: row.after, after: row.before }));
    status.textContent = `${receipt.results.filter((row) => row.status === 'renamed').length} namn sparade. Resultatet för varje konversation visas nedan.`;
  } catch {
    undoChanges = [];
    status.textContent =
      'Resultatet kunde inte bekräftas. Uppdatera och kontrollera namnen i providerapparna innan du försöker igen.';
  } finally {
    view.busy = false;
    try {
      await refresh();
    } catch {
      status.textContent +=
        ' Listan kunde inte uppdateras; stäng dialogen och tryck Uppdatera.';
    }
    selected = selected.map(
      (chat) =>
        view.snapshot?.chats.find((current) => current.key === chat.key) ??
        chat,
    );
    saving = false;
    view.busy = false;
    control<HTMLFieldSetElement>('#rename-controls').disabled = false;
    control<HTMLButtonElement>('#close-rename').disabled = false;
    control<HTMLButtonElement>('#undo-rename').disabled =
      undoChanges.length === 0;
  }
}

/** Connects the single rename dialog. Opening and previewing never write to a provider. */
export function wireBulkRename(
  view: BrowserView,
  refresh: () => Promise<void>,
): void {
  const dialog = control<HTMLDialogElement>('#rename-dialog');
  const loadItems = wireWorkItems(renderRenamePreview);
  const kind = control<HTMLSelectElement>('#rename-kind');
  control<HTMLButtonElement>('#bulk-rename').onclick = () =>
    openRenameDialog(view, false, loadItems);
  control<HTMLButtonElement>('#ado-account').onclick = () =>
    openRenameDialog(view, true, loadItems);
  kind.onchange = () => {
    renderRenameFields();
    if (kind.value === 'work-item') void loadItems();
  };
  for (const id of ['#rename-find', '#rename-value'])
    control<HTMLInputElement>(id).oninput = renderRenamePreview;
  control<HTMLFormElement>('#rename-form').onsubmit = (event) => {
    event.preventDefault();
    if (!control<HTMLButtonElement>('#apply-rename').disabled)
      void saveNames(view, changes, refresh);
  };
  control<HTMLButtonElement>('#undo-rename').onclick = () => {
    void saveNames(view, undoChanges, refresh);
  };
  control<HTMLButtonElement>('#close-rename').onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => {
    if (saving) event.preventDefault();
  });
}
