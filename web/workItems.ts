import { control } from './dom';
import { renameAction } from './renameApi';

type WorkItem = {
  id: number;
  title: string;
  state: string;
  type: string;
  project: string;
};
type WorkItemResponse = {
  status: 'ready' | 'auth-required' | 'configuration-required' | 'error';
  items: WorkItem[];
  connection?: { collectionUrl: string; project: string };
};
// The dashboard has one work-item picker. Its catalog lasts until the next explicit read.
let items: WorkItem[] = [];
let loading = false;

/** Filters the complete assigned catalog without hiding the selected identity in another query. */
function renderWorkItems(changed: () => void): void {
  const select = control<HTMLSelectElement>('#rename-work-item');
  const chosen = select.value;
  const terms = control<HTMLInputElement>('#work-item-search')
    .value.toLocaleLowerCase('sv-SE')
    .split(/\s+/u)
    .filter(Boolean);
  const visible = items.filter((item) =>
    terms.every((term) =>
      `${item.id} ${item.title} ${item.type} ${item.state} ${item.project}`
        .toLocaleLowerCase('sv-SE')
        .includes(term),
    ),
  );
  select.replaceChildren(
    new Option('Välj ett work item…', ''),
    ...visible.map(
      (item) =>
        new Option(
          `#${item.id} – ${item.title} (${item.type}, ${item.state}, ${item.project})`,
          String(item.id),
        ),
    ),
  );
  select.value = chosen;
  control('#work-item-count').textContent =
    `${visible.length} av ${items.length} tilldelade work items`;
  changed();
}

/** Failed or incomplete reads clear the selectable catalog so an earlier account's ids cannot be applied. */
function showWorkItems(response: WorkItemResponse, changed: () => void): void {
  items = response.status === 'ready' ? response.items : [];
  control('#ado-login-fields').hidden = response.status === 'ready';
  control('#work-item-status').textContent = {
    ready: 'Listan visar work items som är tilldelade det inloggade kontot.',
    'auth-required':
      'Logga in med ditt ADO-konto. Sparade uppgifter kunde inte användas.',
    'configuration-required': 'Ange ADO-samlingens adress och logga in.',
    error:
      'Kunde inte läsa ADO. Kontrollera adress, nätverk och inloggning och försök igen.',
  }[response.status];
  if (response.connection) {
    control<HTMLInputElement>('#ado-url').value =
      response.connection.collectionUrl;
    control<HTMLInputElement>('#ado-project').value =
      response.connection.project;
  }
  renderWorkItems(changed);
}

/** Reads assigned items once per click; credentials are cleared from the form on both success and failure. */
async function loadWorkItems(
  authenticate: boolean,
  changed: () => void,
): Promise<void> {
  if (loading) return;
  loading = true;
  const select = control<HTMLSelectElement>('#rename-work-item');
  const button = control<HTMLButtonElement>('#load-work-items');
  const signIn = control<HTMLButtonElement>('#ado-sign-in');
  const password = control<HTMLInputElement>('#ado-password');
  button.disabled = signIn.disabled = select.disabled = true;
  items = [];
  select.replaceChildren(new Option('Läser work items…', ''));
  changed();
  control('#work-item-status').textContent = 'Läser tilldelade work items…';
  try {
    const response = await renameAction<WorkItemResponse>(
      authenticate
        ? {
            action: 'ado-login',
            connection: {
              collectionUrl: control<HTMLInputElement>('#ado-url').value.trim(),
              project: control<HTMLInputElement>('#ado-project').value.trim(),
            },
            username: control<HTMLInputElement>('#ado-username').value.trim(),
            password: password.value,
          }
        : { action: 'assigned-work-items' },
    );
    showWorkItems(response, changed);
  } catch {
    showWorkItems({ status: 'error', items: [] }, changed);
  } finally {
    password.value = '';
    loading = false;
    button.disabled = signIn.disabled = select.disabled = false;
  }
}

/** Connects the single picker to the rename preview; only its selected numeric id crosses that boundary. */
export function wireWorkItems(changed: () => void): () => Promise<void> {
  for (const id of ['#ado-username', '#ado-password'])
    control<HTMLInputElement>(id).onkeydown = (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      void loadWorkItems(true, changed);
    };
  control<HTMLInputElement>('#work-item-search').oninput = () =>
    renderWorkItems(changed);
  control<HTMLSelectElement>('#rename-work-item').onchange = changed;
  control<HTMLButtonElement>('#load-work-items').onclick = () => {
    void loadWorkItems(false, changed);
  };
  control<HTMLButtonElement>('#ado-sign-in').onclick = () => {
    void loadWorkItems(true, changed);
  };
  return () => loadWorkItems(false, changed);
}
