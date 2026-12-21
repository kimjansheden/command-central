import type { FamilySort, Request } from '../types';
import type { BrowserView } from './render';
import { control } from './dom';
import { wireFamilyDrag } from './familyDrag';

/** Keeps family ordering independent of both chat selection and chat drag payloads. */
export function wireFamilyLayout(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  control<HTMLSelectElement>('#family-sort').onchange = (event) => {
    const by = (event.target as HTMLSelectElement).value as FamilySort['by'];
    void act({
      action: 'sort-families',
      sort: { by, direction: by === 'activity' ? 'desc' : 'asc' },
    });
  };
  control<HTMLButtonElement>('#family-direction').onclick = () => {
    const sort = view.snapshot?.familySort ?? {
      by: 'manual',
      direction: 'asc',
    };
    void act({
      action: 'sort-families',
      sort: { ...sort, direction: sort.direction === 'asc' ? 'desc' : 'asc' },
    });
  };
  document.addEventListener('click', (event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-action]')
        : null;
    const group = view.snapshot?.groups.find(
      (item) => item.id === target?.dataset.key,
    );
    if (!target || !group || view.busy) return;
    if (target.dataset.action === 'pin')
      void act({ action: 'pin-group', id: group.id, pinned: !group.pinned });
  });
  wireFamilyDrag(view, act);
}
