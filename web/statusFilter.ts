import type { BrowserView } from './render';
import { control, text } from './dom';

/**
 * The status filter in the conversation list: one checkbox per status the
 * list can show, with buttons that check or clear them all. The hidden
 * statuses are kept per browser.
 */

/** Every status a chat row can show, in list order, with its label. */
export const STATUS_LABELS: Readonly<Record<string, string>> = {
  working: 'Arbetar',
  waiting: 'Väntar på dig',
  limited: 'Gränsstopp',
  unread: 'Oläst',
  idle: 'Inaktiv',
  dusty: 'Äldre',
  unknown: 'Okänd',
};

const STATUSES = Object.keys(STATUS_LABELS);
const STORAGE_KEY = 'command-central.hidden-statuses';

/** A chat's status as the filter knows it; anything unrecognised counts as unknown. */
export function statusKey(status: string): string {
  return Object.hasOwn(STATUS_LABELS, status) ? status : 'unknown';
}

/** The statuses hidden in this browser; storage that cannot be read hides nothing. */
export function storedHiddenStatuses(): string[] {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? '[]',
    );
    return Array.isArray(stored)
      ? STATUSES.filter((status) => stored.includes(status))
      : [];
  } catch {
    return [];
  }
}

function store(hidden: readonly string[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(hidden));
  } catch {
    /* Storage can be unavailable; the filter then lasts for this session only. */
  }
}

/** Applies one status selection for both the menu and overview shortcuts, retaining the browser preference. */
export function setHiddenStatuses(view: BrowserView, hidden: string[]): void {
  view.hiddenStatuses = hidden;
  view.page = 0;
  store(hidden);
}

/** Shows the checked state and a summary such as "Status (2 av 6)". */
export function renderStatusFilter(view: BrowserView): void {
  const shown = STATUSES.length - view.hiddenStatuses.length;
  control('#status-summary').textContent =
    shown === STATUSES.length
      ? 'Alla statusar'
      : `Status (${shown} av ${STATUSES.length})`;
  for (const box of control(
    '#status-options',
  ).querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    box.checked = !view.hiddenStatuses.includes(box.value);
  control<HTMLButtonElement>('#status-all').disabled =
    shown === STATUSES.length;
  control<HTMLButtonElement>('#status-none').disabled = shown === 0;
}

export function wireStatusFilter(view: BrowserView, render: () => void): void {
  const menu = control<HTMLDetailsElement>('#status-filter');
  control('#status-options').replaceChildren(
    ...STATUSES.map((status) => {
      const label = text('label', '');
      const box = text('input', '');
      box.type = 'checkbox';
      box.value = status;
      label.append(box, text('span', STATUS_LABELS[status] ?? status));
      return label;
    }),
  );
  const apply = (hidden: string[]) => {
    setHiddenStatuses(view, hidden);
    render();
  };
  control('#status-options').addEventListener('change', (event) => {
    const box = event.target;
    if (!(box instanceof HTMLInputElement)) return;
    apply(
      box.checked
        ? view.hiddenStatuses.filter((status) => status !== box.value)
        : STATUSES.filter(
            (status) =>
              status === box.value || view.hiddenStatuses.includes(status),
          ),
    );
  });
  control<HTMLButtonElement>('#status-all').onclick = () => apply([]);
  control<HTMLButtonElement>('#status-none').onclick = () =>
    apply([...STATUSES]);
  // Escape and a click elsewhere close the list, as a menu does.
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector('summary')?.focus();
  });
  document.addEventListener('click', (event) => {
    if (
      menu.open &&
      event.target instanceof Node &&
      !menu.contains(event.target)
    )
      menu.open = false;
  });
}
