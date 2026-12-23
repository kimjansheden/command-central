import {
  DELIVERY_GROUPS,
  deliveryGroup,
  isOpenOrder,
  type DeliveryGroup,
  type Order,
  type OrderRegister,
  type OrdersView,
} from '../shared/orders';
import { control, text } from './dom';
import { orderDate, orderRequest } from './orderApi';
import { orderCard, orderOwnerPanels } from './orderRender';
import { renderCoverage, renderOriginals } from './orderOriginals';
import { chooseCoordinator } from './orderCoordinator';
import { updateReceiptLines } from './orderReminder';
import {
  GROUP_ORDER,
  byTitle,
  orderArea,
  orderAreas,
  ownerTitle,
  renderNextSteps,
  renderOverview,
  renderOwnerCards,
  reportOrders,
} from './orderReport';
import { wireOrderControls } from './orderControls';
import { wireSettings } from './settings';

type OrdersState = {
  view?: OrdersView;
  active: boolean;
  loading: boolean;
  signature: string;
  selected: Set<string>;
  /** An evidence state from a link to the report, applied once its filter exists. */
  pendingState: string;
};

/** Register choices: each imported register, the orders found in chats or created here, or all of them. */
const CHATS = '';
const ALL = '*';
const REGISTER_KEY = 'command-central.orders.register';

function rememberedRegister(): string | null {
  try {
    return localStorage.getItem(REGISTER_KEY);
  } catch {
    return null;
  }
}

function rememberRegister(name: string): void {
  try {
    localStorage.setItem(REGISTER_KEY, name);
  } catch {
    // The choice is a convenience; the report works without storage.
  }
}

function selectedRegister(): string {
  return control<HTMLSelectElement>('#orders-register').value;
}

/** The orders of the chosen register; the report and every count read only these. */
function registerOrders(view: OrdersView): Order[] {
  const register = selectedRegister();
  return register === ALL
    ? view.orders
    : view.orders.filter((order) => order.register === register);
}

/** The imported registers the choice covers: one, all of them, or none for orders from chats. */
function shownRegisters(view: OrdersView): OrderRegister[] {
  const name = selectedRegister();
  return name === ALL
    ? view.registers
    : view.registers.filter((register) => register.name === name);
}

/** A section and its navigation link appear only when the chosen registers have content for it. */
function showSection(id: string, shown: boolean): void {
  control(id).hidden = !shown;
  for (const link of document.querySelectorAll<HTMLAnchorElement>(
    `.report-nav a[href="${id}"]`,
  ))
    link.hidden = !shown;
}

/** Lists the registers that hold orders, newest import first, and keeps or restores the choice. */
function fillRegisters(view: OrdersView): void {
  const select = control<HTMLSelectElement>('#orders-register');
  const prior = select.value || rememberedRegister();
  const size = (name: string) =>
    reportOrders(view.orders.filter((order) => order.register === name)).length;
  const imported = [
    ...view.registers.map((register) => register.name),
    ...view.orders.map((order) => order.register),
  ].filter((name, index, names) => name && names.indexOf(name) === index);
  const option = (value: string, label: string) =>
    Object.assign(text('option', label), { value });
  select.replaceChildren(
    ...imported
      .filter((name) => size(name))
      .map((name) => {
        const title =
          view.registers.find((register) => register.name === name)?.title ||
          name;
        return option(name, `${title} (${size(name)})`);
      }),
    ...(size(CHATS)
      ? [option(CHATS, `Från chattar och egna (${size(CHATS)})`)]
      : []),
    option(ALL, `Alla register (${reportOrders(view.orders).length})`),
  );
  const values = [...select.options].map((entry) => entry.value);
  select.value = prior !== null && values.includes(prior) ? prior : values[0]!;
}

/** The header names the chosen register like the report it replaces. */
function renderHeading(view: OrdersView): void {
  const name = selectedRegister();
  const register = view.registers.find((register) => register.name === name);
  control('#orders-eyebrow').textContent = [
    'Privat leveransöversikt',
    register?.period ||
      (name === ALL
        ? 'alla register'
        : name === CHATS
          ? 'Command Central'
          : name),
  ].join(' · ');
  control('#orders-title').textContent =
    register?.title ||
    (name === ALL
      ? 'Alla beställningar'
      : name === CHATS
        ? 'Beställningar från chattar'
        : name);
}

/** The evidence-state filter: one of the four report states, everything, or cancelled orders. */
function matchesState(order: Order, state: string): boolean {
  if (state === 'cancelled')
    return !order.mergedInto && order.status === 'cancelled';
  const group = deliveryGroup(order);
  return group !== null && (!state || group === state);
}

function matchesFilters(order: Order, view: OrdersView): boolean {
  if (!matchesState(order, control<HTMLSelectElement>('#orders-filter').value))
    return false;
  const area = control<HTMLSelectElement>('#orders-project').value;
  if (area && orderArea(order) !== area) return false;
  const group = deliveryGroup(order);
  return [
    order.title,
    order.request,
    order.remaining,
    order.assessment,
    group ? DELIVERY_GROUPS[group].label : '',
    ...order.owners.map((key) => ownerTitle(view, key)),
  ]
    .join(' ')
    .toLocaleLowerCase('sv')
    .includes(
      control<HTMLInputElement>('#orders-search').value.toLocaleLowerCase('sv'),
    );
}

/** The chosen register's requirements that match the filters, in the report's order. */
function shownOrders(view: OrdersView): Order[] {
  return registerOrders(view)
    .filter((order) => matchesFilters(order, view))
    .sort(byTitle);
}

/** The report page for the chosen register's incomplete orders, as a coordinator opens it. */
function incompleteLink(): string {
  const query = new URLSearchParams({
    register: selectedRegister(),
    state: 'incomplete',
  });
  return `${location.origin}/#orders?${query.toString()}`;
}

/** Matching requirements under their area heading, in the report's order. */
function renderOrderList(state: OrdersState): void {
  const view = state.view;
  if (!view) return;
  const changed = () => refreshOrders(state);
  const scoped = registerOrders(view);
  const orders = shownOrders(view);
  const list = control('#orders-list');
  list.replaceChildren(
    ...orderAreas(orders).map((area) => {
      const group = document.createElement('div');
      group.className = 'requirement-group';
      const heading = text('h3', area);
      heading.className = 'group-title';
      group.append(
        heading,
        ...orders
          .filter((order) => orderArea(order) === area)
          .map((order) => orderCard(order, view, changed)),
      );
      return group;
    }),
  );
  for (const checkbox of list.querySelectorAll<HTMLInputElement>(
    '.order-select',
  ))
    checkbox.checked = state.selected.has(
      checkbox.closest<HTMLElement>('[data-order-id]')!.dataset.orderId!,
    );
  control('#orders-count').textContent =
    `${orders.length} av ${reportOrders(scoped).length} krav visas`;
  // Under this filter every shown requirement is incomplete, so all of them can go to a coordinator.
  control('#orders-coordinate-panel').hidden = !(
    control<HTMLSelectElement>('#orders-filter').value === 'incomplete' &&
    orders.length
  );
  if (!orders.length)
    list.append(
      text(
        'p',
        'Inga krav matchar. Ändra filtret, skanna historiken, importera ett register eller skapa en beställning.',
      ),
    );
}

function renderReport(state: OrdersState): void {
  const view = state.view;
  if (!view) return;
  const orders = reportOrders(registerOrders(view));
  renderHeading(view);
  renderOverview(
    orders,
    {
      summary: control('#orders-summary'),
      asof: control('#orders-asof'),
      groups: control('#orders-groups'),
      scope: control('#orders-scope'),
    },
    (group: DeliveryGroup) => {
      control<HTMLSelectElement>('#orders-filter').value = group;
      renderOrderList(state);
      control('#orders-requirements').scrollIntoView({ block: 'start' });
    },
  );
  renderNextSteps(view, orders, control('#orders-next-list'));
  renderOwnerCards(view, orders, control('#orders-owner-cards'));
  const registers = shownRegisters(view);
  showSection(
    '#orders-coverage',
    renderCoverage(registers, control('#orders-coverage-body')),
  );
  showSection(
    '#orders-evidence',
    renderOriginals(view, registers, control('#orders-evidence-list')),
  );
  fillFilters(registerOrders(view));
  const filter = control<HTMLSelectElement>('#orders-filter');
  if (
    state.pendingState &&
    [...filter.options].some((entry) => entry.value === state.pendingState)
  )
    filter.value = state.pendingState;
  state.pendingState = '';
  renderOrderList(state);
  control('#orders-owners').replaceChildren(
    ...orderOwnerPanels(view, registerOrders(view), () => refreshOrders(state)),
  );
}

/** Areas follow the chosen register; cancelled orders get a choice only when there are any. */
function fillFilters(orders: Order[]): void {
  const area = control<HTMLSelectElement>('#orders-project');
  const priorArea = area.value;
  area.replaceChildren(
    Object.assign(text('option', 'Alla områden'), { value: '' }),
    ...orderAreas(reportOrders(orders)).map((name) =>
      Object.assign(text('option', name), { value: name }),
    ),
  );
  area.value = [...area.options].some((entry) => entry.value === priorArea)
    ? priorArea
    : '';
  const state = control<HTMLSelectElement>('#orders-filter');
  const priorState = state.value;
  const cancelled = orders.some((order) => matchesState(order, 'cancelled'));
  state.replaceChildren(
    Object.assign(text('option', 'Alla'), { value: '' }),
    ...GROUP_ORDER.map((group) =>
      Object.assign(text('option', DELIVERY_GROUPS[group].label), {
        value: group,
      }),
    ),
    ...(cancelled
      ? [Object.assign(text('option', 'Avbrutna'), { value: 'cancelled' })]
      : []),
  );
  state.value = [...state.options].some((entry) => entry.value === priorState)
    ? priorState
    : '';
}

/** Summary updates continue while a model menu is focused; order controls retain their selection. */
async function refreshOrders(
  state: OrdersState,
  polled = false,
): Promise<void> {
  if (state.loading) return;
  state.loading = true;
  try {
    const view = await orderRequest<OrdersView>({ kind: 'list' });
    state.view = view;
    control('#orders-location').textContent =
      `Registret ligger i ${view.registerDir}. Platsen väljs under Inställningar.`;
    control('#orders-status').textContent =
      `${view.scan.running ? 'Arbetar… ' : ''}${view.scan.phase} · Historik genomläst: ${view.scan.completeChats}/${view.scan.totalChats} chattar · Senast: ${orderDate(view.scan.finishedAtMs ?? 0)}${view.scan.error ? ` · ${view.scan.error}` : ''} · ${view.orders.filter(isOpenOrder).length} öppna`;
    control<HTMLButtonElement>('#orders-scan').disabled = view.scan.running;
    control<HTMLInputElement>('#orders-enabled').checked =
      view.settings.enabled;
    const signature = JSON.stringify([
      view.orders.map((order) => [order.id, order.revision]),
      view.registers,
      view.receipts,
      view.owners.map((owner) => [
        owner.key,
        owner.title,
        owner.archived,
        owner.model,
        owner.effort,
        owner.daybreak,
      ]),
      view.scan.phase,
    ]);
    const editing =
      control('#orders-workspace').contains(document.activeElement) &&
      ['INPUT', 'SELECT', 'TEXTAREA'].includes(
        document.activeElement?.tagName ?? '',
      );
    // A timed refresh never collapses evidence the operator is reading.
    const reading =
      polled &&
      control('#orders-workspace').querySelector(
        '.order-card details[open], .original[open]',
      );
    if (signature !== state.signature && !editing && !reading) {
      state.signature = signature;
      fillRegisters(view);
      renderReport(state);
    }
    updateReceiptLines(view.receipts, control('#orders-workspace'));
  } catch (error) {
    control('#orders-status').textContent = String(error);
    control('#orders-summary').textContent = String(error);
  } finally {
    state.loading = false;
  }
}

/** Marks the report section in view in the side navigation. */
function wireReportNavigation(): void {
  const links = [
    ...document.querySelectorAll<HTMLAnchorElement>('.report-nav a'),
  ];
  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries.find((entry) => entry.isIntersecting);
      if (!visible) return;
      for (const link of links)
        if (link.hash === `#${visible.target.id}`)
          link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
    },
    { rootMargin: '0px 0px -70% 0px' },
  );
  for (const link of links) {
    const target = document.querySelector(link.hash);
    if (target) observer.observe(target);
  }
  // As in the report, the menu stays open on wide screens and closes on narrow ones and after a choice.
  const menu = document.querySelector<HTMLDetailsElement>('.mobile-navigation');
  const narrow = window.matchMedia('(max-width: 55rem)');
  const adapt = () => {
    if (menu) menu.open = !narrow.matches;
  };
  narrow.addEventListener('change', adapt);
  adapt();
  for (const link of links)
    link.addEventListener('click', () => {
      if (menu && narrow.matches) menu.open = false;
    });
}

/** As in the report, a link to a filtered-out requirement clears the filters and a link to an original opens it. */
function wireReportLinks(state: OrdersState): void {
  control('#orders-workspace').addEventListener('click', (event) => {
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>('a[href^="#"]')
        : null;
    if (!link) return;
    const id = decodeURIComponent(link.hash.slice(1));
    if (id.startsWith('order-') && !document.getElementById(id)) {
      control<HTMLInputElement>('#orders-search').value = '';
      control<HTMLSelectElement>('#orders-project').value = '';
      control<HTMLSelectElement>('#orders-filter').value = '';
      renderOrderList(state);
    }
    const target = document.getElementById(id);
    if (target instanceof HTMLDetailsElement) target.open = true;
  });
}

/** A separate workspace retains the chat DOM and its unsent drafts while navigating. */
export function wireOrders(): void {
  const state: OrdersState = {
    active: false,
    loading: false,
    signature: '',
    selected: new Set(),
    pendingState: '',
  };
  const refresh = () => refreshOrders(state);
  control('#orders-search').oninput = () => renderOrderList(state);
  for (const id of ['#orders-filter', '#orders-project'])
    control(id).onchange = () => renderOrderList(state);
  control('#orders-coordinate').onclick = () => {
    if (state.view)
      chooseCoordinator(
        state.view,
        shownOrders(state.view),
        incompleteLink(),
        () => refreshOrders(state),
      );
  };
  control('#orders-register').onchange = () => {
    rememberRegister(selectedRegister());
    control<HTMLSelectElement>('#orders-project').value = '';
    renderReport(state);
  };
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-workspace]',
  ))
    button.onclick = () => {
      state.active = button.dataset.workspace === 'orders';
      control('#orders-workspace').hidden = !state.active;
      document.body.classList.toggle('orders-active', state.active);
      for (const tab of document.querySelectorAll('[data-workspace]'))
        tab.setAttribute('aria-pressed', String(tab === button));
      if (state.active) void refresh();
    };
  wireOrderControls(() => state.view, refresh, state.selected);
  wireReportNavigation();
  wireReportLinks(state);
  wireSettings(() => {
    state.signature = '';
    if (state.active) void refresh();
  });
  // A link to /#orders, such as the one in a coordination request, opens the register directly,
  // with the register and evidence state it names.
  if (location.hash.startsWith('#orders')) {
    const link = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const register = link.get('register');
    if (register !== null) rememberRegister(register);
    state.pendingState = link.get('state') ?? '';
    document
      .querySelector<HTMLButtonElement>('[data-workspace="orders"]')
      ?.click();
  }
  window.setInterval(() => {
    if (
      state.active &&
      !document.hidden &&
      !document.querySelector('.order-editor[open]')
    )
      void refreshOrders(state, true);
  }, 3000);
}
