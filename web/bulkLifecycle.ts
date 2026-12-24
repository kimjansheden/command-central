import type { Chat } from '../types';
import { chatProvider } from '../shared/provider';
import { renderDashboard, type BrowserView } from './render';
import { control, text } from './dom';
import { renameAction } from './renameApi';
import { rememberSelection } from './selection';

type Operation = 'archive' | 'delete';
type LifecycleResult = {
  key: string;
  title: string;
  status:
    | 'pending'
    | 'running'
    | 'completed'
    | 'conflict'
    | 'blocked'
    | 'awaiting-confirmation'
    | 'unsupported'
    | 'indeterminate';
};
let targets: Chat[] = [];
let operation: Operation = 'archive';
let saving = false;

/** Keeps every bulk action tied to the same explicit checkbox selection. */
export function renderBulkActions(view: BrowserView): void {
  for (const id of ['#bulk-rename', '#bulk-archive', '#bulk-delete'])
    control<HTMLButtonElement>(id).disabled =
      view.busy || !view.selected.length;
}

/** Shows every exact target, including unsupported Gemini archive actions, before submission. */
function renderLifecycleTargets(results?: LifecycleResult[]): void {
  const labels = {
    pending: 'Köar',
    running: 'Pågår…',
    completed: {
      archive: 'Arkiverad',
      delete: 'Raderad',
    }[operation],
    conflict: 'Konflikt: chatten saknas eller har bytt namn',
    blocked: 'Arbetar: vänta tills turen avslutats',
    'awaiting-confirmation': 'Bekräfta raderingen i Codex',
    unsupported: 'Arkivering stöds inte av Gemini CLI',
    indeterminate: 'Ej bekräftat: kontrollera providern',
  };
  control('#lifecycle-targets').replaceChildren(
    ...targets.map((chat, index) => {
      const row = document.createElement('li');
      const result = results?.[index];
      const available = operation === 'delete' || chat.source !== 'gemini';
      row.append(
        text('strong', chat.title),
        text(
          'span',
          `${chatProvider(chat.source)} · ${result ? labels[result.status] : !available ? labels.unsupported : chat.status === 'working' ? labels.blocked : 'Vald'}`,
        ),
      );
      return row;
    }),
  );
}

/** A checked deletion confirmation belongs to this open selection only and is cleared each time the dialog opens. */
function openLifecycle(view: BrowserView, next: Operation): void {
  targets = (view.snapshot?.chats ?? []).filter(
    (chat) => view.selected.includes(chat.key) && !chat.archived,
  );
  if (!targets.length || view.busy) return;
  operation = next;
  control('#lifecycle-progress').hidden = true;
  const deleting = next === 'delete';
  const title = {
    archive: 'Arkivera markerade chattar',
    delete: 'Radera markerade chattar permanent',
  }[next];
  control('#lifecycle-heading').textContent = title;
  control('#lifecycle-delete-warning').hidden = !deleting;
  control('#lifecycle-codex-warning').hidden =
    !deleting || !targets.some((chat) => chat.source === 'codex');
  control('#lifecycle-confirm-field').hidden = !deleting;
  control<HTMLInputElement>('#lifecycle-confirm').checked = false;
  control<HTMLButtonElement>('#apply-lifecycle').textContent = title;
  control<HTMLButtonElement>('#apply-lifecycle').disabled =
    deleting || targets.length > 1000;
  control('#lifecycle-status').textContent =
    targets.length > 1000
      ? 'Välj högst 1 000 konversationer åt gången.'
      : `${targets.length} markerade konversationer. Kontrollera urvalet nedan.`;
  renderLifecycleTargets();
  control<HTMLDialogElement>('#lifecycle-dialog').showModal();
}

/** Displays provider-confirmed outcomes while unfinished targets retain their queue/running state. */
function renderLifecycleProgress(results: LifecycleResult[]): void {
  renderLifecycleTargets(results);
  const settled = results.filter(
    (row) => row.status !== 'pending' && row.status !== 'running',
  ).length;
  const progress = control<HTMLProgressElement>('#lifecycle-progress');
  progress.hidden = false;
  progress.max = targets.length;
  progress.value = settled;
  control('#lifecycle-status').textContent =
    `${settled} av ${targets.length} behandlade. ${results.filter((row) => row.status === 'completed').length} klara.`;
}

/** Observes only this batch's saved receipt; reads bypass the ongoing mutation and never retry it. */
function watchLifecycle(requestId: string): () => void {
  let stopped = false;
  let timer = 0;
  const poll = async () => {
    try {
      const receipt = await renameAction<{ results: LifecycleResult[] } | null>(
        { action: 'lifecycle-progress', requestId },
      );
      if (!stopped && receipt) renderLifecycleProgress(receipt.results);
    } catch {
      // A missed observation does not imply that the provider action failed.
    }
    if (!stopped)
      timer = window.setTimeout(() => {
        void poll();
      }, 1000);
  };
  void poll();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}

/** Applies only confirmed native outcomes so the visible list updates before the subsequent full refresh. */
function applyLifecycleResults(
  view: BrowserView,
  results: LifecycleResult[],
): number {
  const completed = new Set(
    results.filter((row) => row.status === 'completed').map((row) => row.key),
  );
  view.selected = view.selected.filter((key) => !completed.has(key));
  if (view.snapshot) {
    view.snapshot.chats = view.snapshot.chats.filter(
      (chat) => !completed.has(chat.key) && !chat.archived,
    );
  }
  renderDashboard(view);
  renderBulkActions(view);
  return completed.size;
}

/** Sends one reviewed operation without automatic retries. The provider may require its own final deletion approval. */
async function applyLifecycle(
  view: BrowserView,
  refresh: () => Promise<void>,
): Promise<void> {
  if (saving) return;
  saving = view.busy = true;
  // The last action's result makes way for this one's.
  view.notice = '';
  control<HTMLButtonElement>('#apply-lifecycle').disabled = true;
  control<HTMLButtonElement>('#close-lifecycle').disabled = true;
  control<HTMLInputElement>('#lifecycle-confirm').disabled = true;
  const status = control('#lifecycle-status');
  renderLifecycleProgress(
    targets.map(({ key, title }) => ({ key, title, status: 'pending' })),
  );
  status.textContent = `Köar åtgärden för ${targets.length} chattar. Framsteg visas här medan arbetet pågår…`;
  const requestId = crypto.randomUUID();
  const stopWatching = watchLifecycle(requestId);
  try {
    const receipt = await renameAction<{ results: LifecycleResult[] }>({
      action: 'manage-chats',
      requestId,
      operation,
      targets: targets.map(({ key, title }) => ({ key, title })),
      confirmDelete:
        operation === 'delete' &&
        control<HTMLInputElement>('#lifecycle-confirm').checked,
    });
    stopWatching();
    renderLifecycleProgress(receipt.results);
    control<HTMLButtonElement>('#close-lifecycle').disabled = false;
    const completed = applyLifecycleResults(view, receipt.results);
    status.textContent = `${completed} klara av ${targets.length}. Resultatet visas vid varje konversation ovan.`;
    await rememberSelection(view);
  } catch {
    status.textContent =
      'Utfallet kunde inte bekräftas. Uppdatera och kontrollera providern innan du försöker igen.';
  } finally {
    stopWatching();
    view.busy = false;
    try {
      await refresh();
    } catch {
      status.textContent += ' Listan kunde inte uppdateras.';
    }
    saving = view.busy = false;
    control<HTMLButtonElement>('#close-lifecycle').disabled = false;
    control<HTMLInputElement>('#lifecycle-confirm').disabled = false;
  }
}

/** Bulk operations act on checkbox selection across pages and filters, never on title similarity. */
export function wireBulkLifecycle(
  view: BrowserView,
  refresh: () => Promise<void>,
): void {
  for (const next of ['archive', 'delete'] as const)
    control<HTMLButtonElement>(`#bulk-${next}`).onclick = () =>
      openLifecycle(view, next);
  control<HTMLInputElement>('#lifecycle-confirm').onchange = (event) => {
    control<HTMLButtonElement>('#apply-lifecycle').disabled =
      saving ||
      targets.length > 1000 ||
      !(event.target as HTMLInputElement).checked;
  };
  control<HTMLButtonElement>('#apply-lifecycle').onclick = () => {
    void applyLifecycle(view, refresh);
  };
  const dialog = control<HTMLDialogElement>('#lifecycle-dialog');
  control<HTMLButtonElement>('#close-lifecycle').onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => {
    if (saving) event.preventDefault();
  });
}
