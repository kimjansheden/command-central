import { OrderDraft, type Order, type OrderOwner } from '../shared/orders';
import { text } from './dom';
import { orderRequest, orderStatusOptions } from './orderApi';

function textFields(form: HTMLFormElement, order?: Order): void {
  for (const [key, label] of Object.entries({
    title: 'Rubrik',
    request: 'Ursprunglig beställning',
    project: 'Projekt',
    group: 'Område',
    assessment: 'Leverans / status',
    criteria: 'Leveranskriterier',
    remaining: 'Kvarvarande arbete',
    requirements: 'Krav (ett per rad)',
  })) {
    const element = ['title', 'project', 'group'].includes(key)
      ? document.createElement('input')
      : document.createElement('textarea');
    element.id = `order-edit-${key}`;
    element.name = key;
    const field = text('label', label);
    field.htmlFor = element.id;
    const value = order?.[key as keyof Order];
    element.value = Array.isArray(value)
      ? value
          .filter((item): item is string => typeof item === 'string')
          .join('\n')
      : String(value ?? '');
    element.required = key === 'title' || key === 'request';
    form.append(field, element);
  }
}

function ownerChoices(
  order: Order | undefined,
  owners: OrderOwner[],
): HTMLSelectElement {
  const assignment = document.createElement('select');
  assignment.multiple = true;
  assignment.id = 'order-edit-owners';
  assignment.name = 'owners';
  const known = new Map(
    owners.map((owner) => [
      owner.key,
      `${owner.title}${owner.archived ? ' (arkiverad)' : ''}`,
    ]),
  );
  for (const key of order?.owners ?? [])
    if (!known.has(key)) known.set(key, `${key} (saknas)`);
  for (const [value, label] of known) {
    const option = text('option', label);
    option.value = value;
    option.selected = order?.owners.includes(value) ?? false;
    assignment.append(option);
  }
  return assignment;
}

/** Only changed fields become pinned human decisions; unchanged defaults remain classifiable. */
function editedFields(form: HTMLFormElement, order?: Order) {
  const data = new FormData(form);
  const requirements = data.get('requirements');
  const patch = OrderDraft.parse({
    ...Object.fromEntries(data),
    owners: data.getAll('owners'),
    requirements: (typeof requirements === 'string' ? requirements : '')
      .split('\n')
      .filter(Boolean),
    evidence: order?.evidence ?? [],
  });
  return order
    ? Object.fromEntries(
        Object.entries(patch).filter(
          ([key, value]) =>
            JSON.stringify(value) !== JSON.stringify(order[key as keyof Order]),
        ),
      )
    : patch;
}

/** Draft controls live outside list rerenders so polling and filters cannot discard human input. */
export function editOrder(
  order: Order | undefined,
  owners: OrderOwner[],
  saved: () => Promise<void>,
): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'order-editor';
  const form = document.createElement('form');
  form.append(text('h2', order ? 'Redigera beställning' : 'Ny beställning'));
  textFields(form, order);
  const status = document.createElement('select');
  status.id = 'order-edit-status';
  status.name = 'status';
  status.append(...orderStatusOptions());
  status.value = order?.status ?? 'new';
  const statusLabel = text('label', 'Leveransläge');
  statusLabel.htmlFor = status.id;
  const assignment = ownerChoices(order, owners);
  const ownerLabel = text('label', 'Ansvariga chattar (Ctrl för flera)');
  ownerLabel.htmlFor = assignment.id;
  const error = text('p', '');
  error.setAttribute('role', 'status');
  const submit = text('button', 'Spara beställning');
  submit.type = 'submit';
  submit.className = 'primary';
  const cancel = text('button', 'Avbryt');
  cancel.type = 'button';
  cancel.onclick = () => dialog.close();
  form.append(
    statusLabel,
    status,
    ownerLabel,
    assignment,
    error,
    submit,
    cancel,
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    const save = async () => {
      submit.disabled = true;
      await orderRequest({
        kind: 'save',
        ...(order ? { id: order.id, revision: order.revision } : {}),
        patch: editedFields(form, order),
      });
      dialog.close();
      await saved();
    };
    void save().catch((reason: unknown) => {
      error.textContent = String(reason);
      submit.disabled = false;
    });
  };
  dialog.onclose = () => dialog.remove();
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
}
