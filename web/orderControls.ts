import type { OrdersView } from '../shared/orders';
import { control } from './dom';
import { orderRequest } from './orderApi';
import { editOrder } from './orderEditor';

/** Input files are explicitly selected by the operator; importing never starts provider messaging. */
async function importSelectedInventory(): Promise<number> {
  const inventory = control<HTMLInputElement>('#orders-inventory').files?.[0];
  const sources = control<HTMLInputElement>('#orders-import-sources')
    .files?.[0];
  if (!inventory)
    throw new Error('Välj en JSON-fil med orders[] eller requirements[].');
  const result = await orderRequest<{ imported: number }>({
    kind: 'import',
    namespace:
      control<HTMLInputElement>('#orders-import-name').value || inventory.name,
    inventory: JSON.parse(await inventory.text()) as unknown,
    sources: sources
      ? (JSON.parse(await sources.text()) as unknown)
      : undefined,
  });
  return result.imported;
}

/** Binds deliberate register mutations. Scan status and receipt polling belong to the workspace reader. */
export function wireOrderControls(
  getView: () => OrdersView | undefined,
  refresh: () => Promise<void>,
  selected: Set<string>,
): void {
  const status = control('#orders-status');
  const report = (error: unknown) => {
    status.textContent = String(error);
  };
  control('#orders-scan').onclick = () => {
    control<HTMLButtonElement>('#orders-scan').disabled = true;
    status.textContent = 'Startar skanning…';
    void orderRequest({ kind: 'scan' }).then(refresh).catch(report);
  };
  control('#orders-new').onclick = () =>
    editOrder(undefined, getView()?.owners ?? [], refresh);
  control<HTMLInputElement>('#orders-enabled').onchange = (event) => {
    const view = getView();
    if (!view) return;
    void orderRequest({
      kind: 'settings',
      settings: {
        ...view.settings,
        enabled: (event.target as HTMLInputElement).checked,
      },
    })
      .then(refresh)
      .catch(report);
  };
  control('#orders-merge').onclick = () => {
    const ids = [...selected];
    if (ids.length < 2) {
      report(
        'Markera minst två beställningar. Den först markerade blir huvudbeställning.',
      );
      return;
    }
    void orderRequest({ kind: 'merge', ids, targetId: ids[0]! })
      .then(async () => {
        selected.clear();
        await refresh();
      })
      .catch(report);
  };
  control('#orders-import').onclick = () => {
    status.textContent = 'Importerar…';
    void importSelectedInventory()
      .then(async (imported) => {
        status.textContent = `Importerade ${imported} beställningar.`;
        await refresh();
      })
      .catch(report);
  };
  control('#orders-list').onchange = (event) => {
    if (
      !(event.target instanceof HTMLInputElement) ||
      !event.target.classList.contains('order-select')
    )
      return;
    const id =
      event.target.closest<HTMLElement>('[data-order-id]')?.dataset.orderId;
    if (id) {
      if (event.target.checked) selected.add(id);
      else selected.delete(id);
    }
  };
}
