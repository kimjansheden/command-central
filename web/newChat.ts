import './desktopBridge';
import type { Request } from '../types';
import type { BrowserView } from './render';
import { control } from './dom';
import { requestedChoice, wireProviderModels } from './providerModels';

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
      if (selected) {
        input.value = selected;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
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

/** Starts a provider chat only after an explicit form submission; opening or changing providers sends nothing. */
export function wireChatCreation(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  const dialog = control<HTMLDialogElement>('#create-dialog');
  const loadModels = wireProviderModels();
  wireFolderPicker();
  const projects = control<HTMLSelectElement>('#phone-project');
  const folder = control<HTMLInputElement>('#new-folder');
  projects.onchange = () => {
    folder.value = projects.value;
    folder.dispatchEvent(new Event('change', { bubbles: true }));
    if (!projects.value) folder.focus();
  };
  folder.addEventListener('input', () => {
    projects.value = folder.value;
  });
  control<HTMLButtonElement>('#new-chat').onclick = () => {
    if (document.body.classList.contains('remote')) {
      const paths = new Set(
        view.snapshot?.chats.map((chat) => chat.project).filter(Boolean),
      );
      projects.replaceChildren(
        new Option('Välj projekt eller skriv sökvägen nedan', ''),
        ...[...paths].sort().map((path) => new Option(path, path)),
      );
      if (!folder.value && paths.has(view.project)) folder.value = view.project;
      projects.value = paths.has(folder.value) ? folder.value : '';
    }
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
