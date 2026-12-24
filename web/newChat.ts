import './desktopBridge';
import type { Request } from '../types';
import type { BrowserView } from './render';
import { control } from './dom';
import { isFullPath } from '../shared/fullPath';
import { messageTooLong } from './messageLimit';
import { requestedChoice, wireProviderModels } from './providerModels';

/** Fills a field as typing in it would, so that what follows the field hears of it. */
function fillIn(field: HTMLInputElement, value: string): void {
  field.value = value;
  for (const type of ['input', 'change'])
    field.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Says beside the form's buttons what is wrong; empty text takes it back. */
function showProblem(problem: string): void {
  const status = control('#create-status');
  status.textContent = problem;
  status.hidden = !problem;
}

/** Opens Electron's native Explorer directory dialog only after a user gesture; cancellation keeps the path. */
function wireFolderPicker(): void {
  const button = control<HTMLButtonElement>('#browse-folder');
  const input = control<HTMLInputElement>('#new-folder');
  button.disabled = !window.commandCentral;
  input.readOnly = !!window.commandCentral;
  if (!window.commandCentral)
    button.title =
      'Mappväljaren finns i skrivbordsappen. Du kan skriva sökvägen här.';
  const choose = async () => {
    try {
      const selected = await window.commandCentral?.chooseFolder();
      if (selected) fillIn(input, selected);
    } catch {
      showProblem('Mappväljaren kunde inte öppnas.');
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
 * in its own saved projects, so the list follows the provider. Returns what an opened form runs, with
 * whether its folder is to stay as it is.
 */
function wirePhoneProjects(view: BrowserView): (keepFolder: boolean) => void {
  const provider = control<HTMLSelectElement>('#new-provider');
  const projects = control<HTMLSelectElement>('#phone-project');
  const folder = control<HTMLInputElement>('#new-folder');
  /** The folder that the list's project filter filled in; one the user chose or typed is not. */
  let fromFilter = '';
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
  folder.addEventListener('input', () => {
    fromFilter = '';
    showChosen();
  });
  provider.addEventListener('change', list);
  return (keepFolder) => {
    // The project the chat list is filtered on is the likely choice.
    if (!keepFolder && folder.value === fromFilter)
      folder.value = fromFilter =
        view.snapshot?.projects?.find((project) =>
          [project.name, project.folder].includes(view.project),
        )?.folder ?? '';
    list();
  };
}

/** The fields a start needs, in form order, each with what is wrong with its text. */
const CHECKED_FIELDS: readonly [string, (text: string) => string][] = [
  [
    '#new-folder',
    (text) =>
      isFullPath(text)
        ? ''
        : 'Ange hela sökvägen till projektmappen, till exempel C:\\Projekt\\app.',
  ],
  [
    '#new-prompt',
    (text) =>
      text.trim() ? messageTooLong(text) : 'Skriv det första meddelandet.',
  ],
];

/** What became of an action. */
export type ActionResult = {
  /** The server answered it, so what it did is known. */
  answered: boolean;
  /** The phone's entrance refused it, which says nothing about an earlier try. */
  refused?: boolean;
  /** The state the server gave a new chat. */
  state?: string;
};

type Creation = Extract<Request, { action: 'create-chat' }>;

/** Two submissions of an unchanged form differ only in their id. */
const sameContent = (one: Creation, other: Creation) =>
  JSON.stringify({ ...one, requestId: '' }) ===
  JSON.stringify({ ...other, requestId: '' });

/** Starts a provider chat only after an explicit form submission; opening or changing providers sends nothing. */
export function wireChatCreation(
  view: BrowserView,
  perform: (request: Request) => Promise<ActionResult>,
): void {
  const dialog = control<HTMLDialogElement>('#create-dialog');
  const loadModels = wireProviderModels();
  wireFolderPicker();
  const listProjects = wirePhoneProjects(view);
  const family = control<HTMLSelectElement>('#new-family');
  const title = control<HTMLInputElement>('#new-title');
  const prompt = control<HTMLTextAreaElement>('#new-prompt');
  /** The last start, while it is not known what became of it. */
  let unanswered: Creation | undefined;
  for (const [selector] of CHECKED_FIELDS)
    control(selector).addEventListener('input', () => showProblem(''));
  control<HTMLButtonElement>('#new-chat').onclick = () => {
    showProblem('');
    // A start that got no answer keeps its folder and family, so that trying again is the same start.
    const again = unanswered?.prompt === prompt.value.trim();
    if (document.body.classList.contains('remote')) listProjects(again);
    if (!again) family.value = view.groupId;
    // A view such as Utan familj is no family to choose.
    if (family.selectedIndex < 0) family.value = '';
    dialog.showModal();
    void loadModels();
  };
  control<HTMLButtonElement>('#cancel-create').onclick = () => dialog.close();
  control<HTMLFormElement>('#create-form').onsubmit = (event) => {
    event.preventDefault();
    if (view.busy) return;
    const read = (selector: string) =>
      control<HTMLInputElement>(selector).value.trim();
    for (const [selector, problemWith] of CHECKED_FIELDS) {
      const field = control<HTMLInputElement | HTMLTextAreaElement>(selector);
      const problem = problemWith(field.value);
      if (!problem) continue;
      showProblem(problem);
      field.focus();
      return;
    }
    const familyId = read('#new-family');
    const request: Creation = {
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
    // The server answers a repeated id with what became of that start, instead of starting another.
    if (unanswered && sameContent(unanswered, request))
      request.requestId = unanswered.requestId;
    dialog.close();
    void perform(request).then(({ answered, refused, state }) => {
      if (!refused) unanswered = answered ? undefined : request;
      if (state !== 'created') return;
      if (title.value.trim() === (request.title ?? '')) title.value = '';
      if (prompt.value.trim() === request.prompt) prompt.value = '';
    });
  };
}
