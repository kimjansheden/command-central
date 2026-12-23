import './desktopBridge';
import type { Request } from '../types';
import type { BrowserView } from './render';
import { control } from './dom';
import { isFullPath } from '../shared/fullPath';
import { requestedChoice, wireProviderModels } from './providerModels';

/** Fills a field as typing in it would, so that what follows the field hears of it. */
function fillIn(field: HTMLInputElement, value: string): void {
  field.value = value;
  for (const type of ['input', 'change'])
    field.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Opens Electron's native Explorer directory dialog only after a user gesture; cancellation keeps the path. */
function wireFolderPicker(): void {
  const button = control<HTMLButtonElement>('#browse-folder');
  const input = control<HTMLInputElement>('#new-folder');
  const status = control('#folder-status');
  button.disabled = !window.commandCentral;
  input.readOnly = !!window.commandCentral;
  if (!window.commandCentral)
    button.title =
      'Mappväljaren finns i skrivbordsappen. Du kan skriva sökvägen här.';
  const choose = async () => {
    try {
      const selected = await window.commandCentral?.chooseFolder();
      if (selected) fillIn(input, selected);
      status.hidden = true;
    } catch {
      status.textContent = 'Mappväljaren kunde inte öppnas.';
      status.hidden = false;
    }
  };
  button.onclick = () => {
    void choose();
  };
  if (window.commandCentral)
    input.onclick = () => {
      void choose();
    };
}

/**
 * Lists the folders a chat can start in for a phone, which has no folder dialog. Codex starts chats only
 * in its own saved projects, so the list follows the provider. Returns what an opened form runs.
 */
function wirePhoneProjects(view: BrowserView): () => void {
  const provider = control<HTMLSelectElement>('#new-provider');
  const projects = control<HTMLSelectElement>('#phone-project');
  const folder = control<HTMLInputElement>('#new-folder');
  const showChosen = () => {
    projects.value = folder.value;
    // A typed folder is not in the list.
    if (projects.selectedIndex < 0) projects.value = '';
  };
  const list = () => {
    const offered = (view.snapshot?.projects ?? []).filter(
      (project) => project.codex || provider.value !== 'codex',
    );
    projects.replaceChildren(
      new Option('Välj projekt eller skriv sökvägen nedan', ''),
      ...offered.map((project) => new Option(project.name, project.folder)),
    );
    showChosen();
  };
  projects.onchange = () => {
    fillIn(folder, projects.value);
    if (!projects.value) folder.focus();
  };
  folder.addEventListener('input', showChosen);
  provider.addEventListener('change', list);
  return () => {
    // The project the chat list is filtered on is the likely choice.
    folder.value ||=
      view.snapshot?.projects?.find((project) =>
        [project.name, project.folder].includes(view.project),
      )?.folder ?? '';
    list();
  };
}

/** Starts a provider chat only after an explicit form submission; opening or changing providers sends nothing. */
export function wireChatCreation(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  const dialog = control<HTMLDialogElement>('#create-dialog');
  const loadModels = wireProviderModels();
  wireFolderPicker();
  const listProjects = wirePhoneProjects(view);
  const folder = control<HTMLInputElement>('#new-folder');
  const folderStatus = control('#folder-status');
  const clearFolderStatus = () => {
    folderStatus.hidden = true;
  };
  folder.addEventListener('input', clearFolderStatus);
  control<HTMLButtonElement>('#new-chat').onclick = () => {
    clearFolderStatus();
    if (document.body.classList.contains('remote')) listProjects();
    control<HTMLSelectElement>('#new-family').value = view.groupId;
    dialog.showModal();
    void loadModels();
  };
  control<HTMLButtonElement>('#cancel-create').onclick = () => dialog.close();
  control<HTMLFormElement>('#create-form').onsubmit = (event) => {
    event.preventDefault();
    if (view.busy) return;
    const read = (selector: string) =>
      control<HTMLInputElement>(selector).value.trim();
    if (!isFullPath(folder.value)) {
      folderStatus.textContent =
        'Ange hela sökvägen till projektmappen, till exempel C:\\Projekt\\app.';
      folderStatus.hidden = false;
      folder.focus();
      return;
    }
    const familyId = read('#new-family');
    const request: Extract<Request, { action: 'create-chat' }> = {
      action: 'create-chat',
      requestId: crypto.randomUUID(),
      provider: read('#new-provider') as 'claude' | 'codex' | 'gemini',
      folder: read('#new-folder'),
      title: read('#new-title') || undefined,
      prompt: read('#new-prompt'),
      familyId: familyId || undefined,
      ...requestedChoice({
        model: read('#new-model'),
        effort: read('#new-effort'),
        daybreak: read('#new-daybreak'),
      }),
    };
    dialog.close();
    void act(request);
  };
}
