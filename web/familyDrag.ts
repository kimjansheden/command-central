import type { Request } from '../types';
import type { BrowserView } from './render';
import { control } from './dom';

/** Moves a card in layout and animates neighbouring cards from their previous on-screen positions. */
function previewDrop(row: HTMLElement, pointerY: number): void {
  const root = row.parentElement!;
  const rows = [...root.querySelectorAll<HTMLElement>('[data-family-id]')];
  const peers = rows.filter(
    (item) => item !== row && item.dataset.pinned === row.dataset.pinned,
  );
  if (!peers.length) return;
  const localY = pointerY - root.getBoundingClientRect().top + root.scrollTop;
  const before =
    peers.find((item) => localY < item.offsetTop + item.offsetHeight / 2) ??
    peers.at(-1)!.nextElementSibling;
  if (before === row || before === row.nextElementSibling) return;
  const positions = new Map(
    rows.map((item) => [item, item.getBoundingClientRect().top]),
  );
  rows.forEach((item) =>
    item.getAnimations().forEach((animation) => animation.cancel()),
  );
  root.insertBefore(row, before);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const item of rows) {
    const distance = positions.get(item)! - item.getBoundingClientRect().top;
    if (distance && item !== row)
      item.animate(
        [
          { transform: `translateY(${distance}px)` },
          { transform: 'translateY(0)' },
        ],
        { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
  }
}

/** Previews family order locally; only a completed drop submits a permutation to the server. */
export function wireFamilyDrag(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  const root = control('#groups');
  let dragged: HTMLElement | null = null;
  let original: HTMLElement[] = [];
  const finish = (commit: boolean) => {
    if (!dragged) return;
    dragged.classList.remove('family-dragging');
    const ids = [...root.querySelectorAll<HTMLElement>('[data-family-id]')].map(
      (row) => row.dataset.familyId!,
    );
    if (!commit) original.forEach((row) => root.append(row));
    dragged = null;
    delete document.documentElement.dataset.interacting;
    if (
      commit &&
      ids.some((id, index) => id !== original[index]?.dataset.familyId)
    )
      void act({ action: 'reorder-families', ids });
  };
  root.addEventListener('dragstart', (event) => {
    const row =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-family-id]')
        : null;
    if (!row || !event.dataTransfer || view.busy) return;
    dragged = row;
    original = [...root.querySelectorAll<HTMLElement>('[data-family-id]')];
    event.dataTransfer.setData(
      'application/x-command-central-family',
      row.dataset.familyId!,
    );
    event.dataTransfer.effectAllowed = 'move';
    row.classList.add('family-dragging');
    document.documentElement.dataset.interacting = 'family-drag';
  });
  root.addEventListener('dragover', (event) => {
    if (!dragged || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    previewDrop(dragged, event.clientY);
    const bounds = root.getBoundingClientRect();
    if (event.clientY < bounds.top + 30) root.scrollTop -= 14;
    if (event.clientY > bounds.bottom - 30) root.scrollTop += 14;
  });
  root.addEventListener('drop', (event) => {
    if (!dragged) return;
    event.preventDefault();
    finish(true);
  });
  document.addEventListener('dragend', () => finish(false));
}
