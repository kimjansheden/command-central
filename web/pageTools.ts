import { control } from './dom';

/** The register database's full path, ready to paste to a coordinator. */
export function registerFile(directory: string): string {
  const separator = directory.includes('\\') ? '\\' : '/';
  return `${directory.replace(/[\\/]+$/, '')}${separator}orders.sqlite`;
}

/** Copies the register's full path after an explicit click and acknowledges the outcome on the button. */
export function wireRegisterPathCopy(): void {
  const button = control<HTMLButtonElement>('#copy-register-path');
  const label = button.textContent?.trim() ?? '';
  button.onclick = () => {
    const directory = control('#register-directory').textContent?.trim() ?? '';
    if (!directory || directory === '—') return;
    const value = registerFile(directory);
    button.title = value;
    void navigator.clipboard
      .writeText(value)
      .then(
        () => {
          button.textContent = 'Kopierat';
        },
        () => {
          button.textContent = 'Kunde inte kopiera';
        },
      )
      .finally(() =>
        window.setTimeout(() => {
          button.textContent = label;
        }, 2000),
      );
  };
}

/**
 * The arrow at the bottom of the report's side navigation returns to the top of the page.
 * It is fixed to the window, so it follows the navigation's left edge as the layout moves.
 */
export function wireBackToTop(): void {
  const button = control<HTMLButtonElement>('#back-to-top');
  const nav = button.closest<HTMLElement>('.report-nav');
  const align = () => {
    if (nav?.offsetParent)
      button.style.left = `${Math.max(16, nav.getBoundingClientRect().left)}px`;
  };
  if (nav) new ResizeObserver(align).observe(nav);
  window.addEventListener('resize', align);
  button.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
}
