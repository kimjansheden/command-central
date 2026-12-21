/**
 * Tables in a chat message: each scrolls sideways inside the message instead
 * of squeezing its columns, and a column's width follows a drag on the right
 * edge of its header. The widths last while the message stays drawn.
 */

const MIN_WIDTH = 56;
const STEP = 16;

/** Gives one header a handle that sets its column's width. */
function addHandle(header: HTMLTableCellElement): void {
  const handle = document.createElement('span');
  handle.className = 'col-resize';
  handle.tabIndex = 0;
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute(
    'aria-label',
    `Ändra bredd på kolumnen ${header.textContent ?? ''}`,
  );
  const set = (width: number) => {
    const fixed = `${Math.max(MIN_WIDTH, Math.round(width))}px`;
    // A table sizes a column by its header; the three together overrule the width its content asks for.
    Object.assign(header.style, {
      width: fixed,
      minWidth: fixed,
      maxWidth: fixed,
    });
  };
  let start: { x: number; width: number } | null = null;
  handle.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    start = { x: event.clientX, width: header.getBoundingClientRect().width };
    handle.setPointerCapture(event.pointerId);
    document.documentElement.dataset.interacting = 'column-resize';
  };
  handle.onpointermove = (event) => {
    if (start) set(start.width + event.clientX - start.x);
  };
  const finish = () => {
    if (!start) return;
    start = null;
    delete document.documentElement.dataset.interacting;
  };
  handle.onpointerup = finish;
  handle.onpointercancel = finish;
  handle.ondblclick = () =>
    Object.assign(header.style, { width: '', minWidth: '', maxWidth: '' });
  handle.onkeydown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    set(
      header.getBoundingClientRect().width +
        (event.key === 'ArrowRight' ? STEP : -STEP),
    );
  };
  header.append(handle);
}

/** Wraps every table under `root` in its own sideways scroll and makes its columns resizable. */
export function enhanceTables(root: HTMLElement): void {
  for (const table of root.querySelectorAll('table')) {
    const scroll = document.createElement('div');
    scroll.className = 'reader-table';
    table.replaceWith(scroll);
    scroll.append(table);
    table.querySelectorAll('th').forEach(addHandle);
  }
}
