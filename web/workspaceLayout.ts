import type { DashboardLayout, Request } from '../types';
import type { BrowserView } from './render';
import { control } from './dom';

const defaults: DashboardLayout = {
  familiesWidth: 260,
  composerWidth: 300,
  wrapTitles: false,
  searchMessages: false,
};

/** Choices a phone keeps for itself, since the server lets only the computer change the shared layout. */
type LayoutChoice = 'wrapTitles' | 'searchMessages';
const isPhone = () => document.body.classList.contains('remote');

/** The choice as this device shows it: a phone's own when it has made one, otherwise the shared one. */
export function layoutChoice(
  key: LayoutChoice,
  layout: DashboardLayout = defaults,
): boolean {
  if (isPhone())
    try {
      const own = localStorage.getItem(key);
      if (own !== null) return own === '1';
    } catch {
      /* Without storage a phone shows the shared choice. */
    }
  return layout[key];
}

/** Keeps a choice on the phone it was made on, or in the shared layout when made on the computer. */
export function keepLayoutChoice(
  key: LayoutChoice,
  value: boolean,
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  if (!isPhone()) {
    void act({ action: 'set-dashboard-layout', layout: { [key]: value } });
    return;
  }
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* Without storage a phone shows the shared choice. */
  }
  renderWorkspaceLayout(view.snapshot?.dashboardLayout, view.busy);
}

/** Applies server-owned presentation preferences; live pointer previews remain untouched until release. */
export function renderWorkspaceLayout(layout = defaults, busy = false): void {
  if (busy || document.documentElement.dataset.interacting === 'panel-resize')
    return;
  const workspace = control('.workspace');
  workspace.style.setProperty('--families-width', `${layout.familiesWidth}px`);
  workspace.style.setProperty('--composer-width', `${layout.composerWidth}px`);
  const wrapTitles = layoutChoice('wrapTitles', layout);
  document.body.classList.toggle('wrap-titles', wrapTitles);
  control<HTMLInputElement>('#wrap-titles').checked = wrapTitles;
  for (const key of ['familiesWidth', 'composerWidth'] as const)
    control(`[data-resize="${key}"]`).setAttribute(
      'aria-valuenow',
      String(layout[key]),
    );
}

/** Limits panel widths to the available workspace while leaving the conversation list usable. */
function panelWidth(
  key: 'familiesWidth' | 'composerWidth',
  width: number,
): number {
  const workspace = control('.workspace');
  const other = control(
    key === 'familiesWidth' ? '.composer' : '.sidebar',
  ).getBoundingClientRect().width;
  const reserve = matchMedia('(max-width: 1100px)').matches ? 0 : other + 16;
  const minimum = key === 'familiesWidth' ? 200 : 250;
  return Math.round(
    Math.max(
      minimum,
      Math.min(
        width,
        key === 'familiesWidth' ? 600 : 650,
        workspace.clientWidth - reserve - 346,
      ),
    ),
  );
}

/** Pointer capture keeps resizing continuous across panel boundaries; only release saves to the server. */
function wireSeparator(
  separator: HTMLElement,
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  const key = separator.dataset.resize as 'familiesWidth' | 'composerWidth';
  const panel = control(key === 'familiesWidth' ? '.sidebar' : '.composer');
  const workspace = control('.workspace');
  let start: { x: number; width: number } | null = null;
  const apply = (width: number) => {
    const value = panelWidth(key, width);
    workspace.style.setProperty(
      key === 'familiesWidth' ? '--families-width' : '--composer-width',
      `${value}px`,
    );
    separator.setAttribute('aria-valuenow', String(value));
    return value;
  };
  separator.onpointerdown = (event) => {
    if (event.button !== 0 || view.busy) return;
    event.preventDefault();
    start = { x: event.clientX, width: panel.getBoundingClientRect().width };
    separator.setPointerCapture(event.pointerId);
    document.documentElement.dataset.interacting = 'panel-resize';
  };
  separator.onpointermove = (event) => {
    if (start)
      apply(
        start.width +
          (event.clientX - start.x) * (key === 'familiesWidth' ? 1 : -1),
      );
  };
  separator.onpointerup = (event) => {
    if (!start) return;
    const width = apply(
      start.width +
        (event.clientX - start.x) * (key === 'familiesWidth' ? 1 : -1),
    );
    start = null;
    separator.releasePointerCapture(event.pointerId);
    delete document.documentElement.dataset.interacting;
    void act({ action: 'set-dashboard-layout', layout: { [key]: width } });
  };
  separator.onpointercancel = () => {
    if (start) apply(start.width);
    start = null;
    delete document.documentElement.dataset.interacting;
  };
  separator.onkeydown = (event) => {
    if (view.busy || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight'))
      return;
    event.preventDefault();
    const width = apply(
      panel.getBoundingClientRect().width +
        (event.key === 'ArrowRight' ? 20 : -20) *
          (key === 'familiesWidth' ? 1 : -1),
    );
    void act({ action: 'set-dashboard-layout', layout: { [key]: width } });
  };
}

const panels = {
  families: { toggle: '#toggle-families', hiddenClass: 'hide-families' },
  composer: { toggle: '#toggle-composer', hiddenClass: 'hide-composer' },
} as const;
const storageKey = (name: keyof typeof panels) => `hide-${name}`;

/** Collapsed panels are a per-device view choice, so they live in the browser rather than on the server. */
function setPanelHidden(name: keyof typeof panels, hidden: boolean): void {
  const { toggle, hiddenClass } = panels[name];
  document.body.classList.toggle(hiddenClass, hidden);
  control(toggle).setAttribute('aria-pressed', String(!hidden));
  try {
    localStorage.setItem(storageKey(name), hidden ? '1' : '0');
  } catch {
    /* Storage can be unavailable; the panel state then lasts for this session only. */
  }
}

/** Buttons and Ctrl+B / Ctrl+Shift+B fold the family and tag panels in and out. */
function wirePanelToggles(): void {
  for (const name of Object.keys(panels) as (keyof typeof panels)[]) {
    let hidden = false;
    try {
      hidden = localStorage.getItem(storageKey(name)) === '1';
    } catch {
      /* Start with the panel visible. */
    }
    setPanelHidden(name, hidden);
    for (const fold of document.querySelectorAll<HTMLElement>(
      `[data-fold="${name}"]`,
    ))
      fold.onclick = () =>
        setPanelHidden(
          name,
          !document.body.classList.contains(panels[name].hiddenClass),
        );
  }
  document.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key.toLowerCase() !== 'b') return;
    event.preventDefault();
    control(panels[event.shiftKey ? 'composer' : 'families'].toggle).click();
  });
}

/** Wiring changes only layout preferences; chat and family membership stay independent. */
export function wireWorkspaceLayout(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  wirePanelToggles();
  control<HTMLInputElement>('#wrap-titles').onchange = (event) => {
    keepLayoutChoice(
      'wrapTitles',
      (event.target as HTMLInputElement).checked,
      view,
      act,
    );
  };
  for (const separator of document.querySelectorAll<HTMLElement>(
    '[data-resize]',
  )) {
    wireSeparator(separator, view, act);
  }
}
