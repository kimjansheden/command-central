import { control } from './dom';

/** The first and last columns hold the checkbox and the open button; the five between them resize. */
const COLUMNS = [
  { width: 48, min: 48, resizable: false },
  { width: 440, min: 160, resizable: true },
  { width: 220, min: 120, resizable: true },
  { width: 220, min: 120, resizable: true },
  { width: 100, min: 70, resizable: true },
  { width: 130, min: 90, resizable: true },
  { width: 84, min: 84, resizable: false },
] as const;
const STORAGE_KEY = 'column-widths';
const STEP = 16;

/** Column widths are a per-device view choice, so they live in the browser rather than on the server. */
function loadWidths(): number[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '');
    if (Array.isArray(stored) && stored.length === COLUMNS.length)
      return COLUMNS.map((column, index) => {
        const width = Number(stored[index]);
        return Number.isFinite(width)
          ? Math.max(column.min, Math.round(width))
          : column.width;
      });
  } catch {
    /* Missing or unreadable storage falls back to the defaults. */
  }
  return COLUMNS.map((column) => column.width);
}

function saveWidths(widths: number[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
  } catch {
    /* Without storage the widths last for this session only. */
  }
}

/** Drag the right edge of a header, use Left/Right on it, or double-click it to restore the default width. */
export function wireColumnResize(): void {
  const table = control<HTMLTableElement>('.table-scroll table');
  const cols = [...table.querySelectorAll<HTMLElement>('colgroup col')];
  const headers = [...table.querySelectorAll<HTMLElement>('thead th')];
  const widths = loadWidths();
  const apply = () => {
    // The last column stays unsized so it absorbs spare width and every drag moves its edge one to one.
    cols.slice(0, -1).forEach((col, index) => {
      col.style.width = `${widths[index]}px`;
    });
    table.style.minWidth = `${widths.reduce((sum, width) => sum + width, 0)}px`;
  };
  const set = (index: number, width: number) => {
    widths[index] = Math.max(COLUMNS[index]!.min, Math.round(width));
    apply();
  };
  apply();
  headers.forEach((header, index) => {
    if (!COLUMNS[index]?.resizable) return;
    // The handle sits inside the header, so the header keeps its own text as its accessible name.
    const caption = header.textContent ?? '';
    const label = document.createElement('span');
    label.id = `column-label-${index}`;
    label.textContent = caption;
    header.replaceChildren(label);
    header.setAttribute('aria-labelledby', label.id);
    const handle = document.createElement('span');
    handle.className = 'col-resize';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', `Ändra bredd på kolumnen ${caption}`);
    let start: { x: number; width: number } | null = null;
    handle.onpointerdown = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      start = { x: event.clientX, width: widths[index]! };
      handle.setPointerCapture(event.pointerId);
      document.documentElement.dataset.interacting = 'column-resize';
    };
    handle.onpointermove = (event) => {
      if (start) set(index, start.width + event.clientX - start.x);
    };
    const finish = () => {
      if (!start) return;
      start = null;
      delete document.documentElement.dataset.interacting;
      saveWidths(widths);
    };
    handle.onpointerup = finish;
    handle.onpointercancel = finish;
    handle.ondblclick = () => {
      set(index, COLUMNS[index]!.width);
      saveWidths(widths);
    };
    handle.onkeydown = (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      set(index, widths[index]! + (event.key === 'ArrowRight' ? STEP : -STEP));
      saveWidths(widths);
    };
    header.append(handle);
  });
}
