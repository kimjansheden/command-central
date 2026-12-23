import type { Order, OrderOwner, OrderReminder } from '../shared/orders';
import { daybreakFor } from '../shared/modelCatalog';
import { chatProvider } from '../shared/provider';
import { api } from './transport';
import { text } from './dom';
import { orderDate, orderRequest } from './orderApi';

type Catalog = {
  models: {
    id: string;
    label: string;
    efforts: string[];
    daybreak?: boolean;
  }[];
  error?: string;
};
const STATUS: Record<OrderReminder['status'], string> = {
  preparing: 'Förbereder underlag',
  sending: 'Skickar',
  queued: 'Köad för nästa tillämpliga tur',
  received: 'Mottagen av chatten',
  failed: 'Skickades inte',
  indeterminate:
    'Osäkert sändningsutfall – kontrollera chatten före ny sändning',
};

export function receiptText(receipt: OrderReminder): string {
  const daybreak =
    receipt.daybreak === undefined
      ? ''
      : ` / Daybreak ${receipt.daybreak ? 'på' : 'av'}`;
  return `${receipt.purpose === 'coordinator' ? 'Samordning · ' : ''}${orderDate(receipt.updatedAtMs)} · ${STATUS[receipt.status]} · Begärt: ${receipt.model ?? 'behåll modell'} / ${receipt.effort ?? 'behåll effort'}${daybreak} · Observerat: ${receipt.observedModel ?? 'ej verifierat'} / ${receipt.observedEffort ?? 'ej verifierat'} · Underlag v1 · ${receipt.id}${receipt.error ? ` · ${receipt.error}` : ''}`;
}

/** Marks a line as showing one receipt; later reads keep its text current. */
export function followReceipt(
  line: HTMLElement,
  id: string,
  prefix = '',
): HTMLElement {
  line.dataset.receipt = id;
  line.dataset.receiptPrefix = prefix;
  return line;
}

/**
 * Brings every receipt line up to date with the latest read, in place.
 * The report is not redrawn while the operator reads, so a line can otherwise keep an earlier state.
 */
export function updateReceiptLines(
  receipts: OrderReminder[],
  root: ParentNode,
): void {
  const byId = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  for (const line of root.querySelectorAll<HTMLElement>('[data-receipt]')) {
    const receipt = byId.get(line.dataset.receipt ?? '');
    if (receipt)
      line.textContent = `${line.dataset.receiptPrefix ?? ''}${receiptText(receipt)}`;
  }
}

/** Provider choices stay native parameters and are populated from the current account catalog. */
function modelChoices(owner: OrderOwner, status: HTMLElement) {
  const model = document.createElement('select');
  model.setAttribute('aria-label', `Modell för ${owner.title}`);
  const effort = document.createElement('select');
  effort.setAttribute('aria-label', `Thinking effort för ${owner.title}`);
  const keepModel = text('option', 'Behåll aktuell modell');
  keepModel.value = '';
  model.append(keepModel);
  const keepEffort = text('option', 'Behåll aktuell effort');
  keepEffort.value = '';
  effort.append(keepEffort);
  model.disabled = !owner.canOverride;
  effort.disabled = true;
  const daybreak = document.createElement('select');
  daybreak.setAttribute('aria-label', `Daybreak för ${owner.title}`);
  daybreak.append(
    new Option('Behåll aktuellt Daybreak-val', ''),
    new Option('Daybreak på', 'on'),
    new Option('Daybreak av', 'off'),
  );
  daybreak.hidden = true;
  let catalog: Catalog | undefined;
  const load = async () => {
    if (catalog || !owner.canOverride) return;
    const response = await api('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'provider-models',
        provider: chatProvider(owner.source),
      }),
    });
    if (!response.ok) throw new Error('Modellkatalogen kunde inte läsas.');
    catalog = (await response.json()) as Catalog;
    for (const entry of catalog.models) {
      const option = text('option', entry.label);
      option.value = entry.id;
      model.append(option);
    }
    if (catalog.error) status.textContent = catalog.error;
    updateChoices();
  };
  const resultingModel = () =>
    catalog?.models.find((entry) => entry.id === (model.value || owner.model));
  /** Offers what the resulting model has; a choice it lacks is not kept. */
  const updateChoices = () => {
    const selected = resultingModel();
    daybreak.hidden = owner.daybreak === undefined || !selected?.daybreak;
    if (daybreak.hidden) daybreak.value = '';
    effort.replaceChildren(keepEffort);
    for (const value of selected?.efforts ?? []) {
      const option = text('option', value);
      option.value = value;
      effort.append(option);
    }
    effort.disabled = effort.options.length <= 1;
  };
  model.onfocus = () =>
    void load().catch((error: unknown) => {
      status.textContent = String(error);
    });
  model.onchange = () => {
    updateChoices();
    const selected = resultingModel();
    status.textContent =
      selected && daybreakFor(selected, owner.daybreak) === false
        ? `Daybreak stängs av, eftersom ${selected.label} inte har det.`
        : owner.overrideReason;
  };
  // Loading on pointer entry also makes the native menu complete before the first selection.
  return { model, effort, daybreak };
}

/** Each explicit button click reserves one id. A failed HTTP exchange keeps that id for safe receipt lookup. */
export function ownerReminder(
  owner: OrderOwner | undefined,
  orders: Order[],
  changed: () => Promise<void>,
  previous?: OrderReminder,
): HTMLElement {
  const panel = document.createElement('div');
  panel.className = 'order-reminder';
  if (!owner || owner.archived) {
    panel.append(
      text(
        'p',
        'Ägaren saknas eller är arkiverad. Redigera beställningen och tilldela en aktiv chatt för att påminna.',
      ),
    );
    return panel;
  }
  panel.append(
    text(
      'p',
      `${owner.title} · Sparad modell: ${owner.model ?? 'okänd'} / ${owner.effort ?? 'okänd'} · ${orderDate(owner.settingsAtMs)}`,
    ),
  );
  const status = text('p', owner.overrideReason);
  status.setAttribute('role', 'status');
  const { model, effort, daybreak } = modelChoices(owner, status);
  panel.onpointerenter = model.onfocus;
  const button = text(
    'button',
    orders.length === 1
      ? 'Skicka påminnelse om uppdraget'
      : `Påminn ägaren om ${orders.length} uppdrag`,
  );
  button.type = 'button';
  if (previous && ['preparing', 'sending'].includes(previous.status)) {
    button.disabled = true;
    status.textContent = receiptText(previous);
    followReceipt(status, previous.id);
  }
  button.title =
    'Klicket skickar påminnelsen med fryst underlag till denna chatt.';
  const requestId = crypto.randomUUID();
  button.onclick = () => {
    button.disabled = true;
    model.disabled = true;
    effort.disabled = true;
    daybreak.disabled = true;
    status.textContent = 'Sparar sändavsikt och fryser underlaget…';
    followReceipt(status, requestId);
    void orderRequest<OrderReminder>({
      kind: 'remind',
      requestId,
      ownerKey: owner.key,
      orderIds: orders.map((order) => order.id),
      ...(model.value ? { model: model.value } : {}),
      ...(effort.value ? { effort: effort.value } : {}),
      ...(daybreak.value ? { daybreak: daybreak.value === 'on' } : {}),
    })
      .then(async (receipt) => {
        status.textContent = receiptText(receipt);
        await changed();
      })
      .catch((error: unknown) => {
        status.textContent = `${String(error)} Sändnings-id: ${requestId}. Läs om vyn för kvitto; inget automatiskt omförsök görs.`;
      });
  };
  panel.append(model, effort, daybreak, button, status);
  return panel;
}
