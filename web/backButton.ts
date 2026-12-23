/**
 * Android's back button. The app's `MainActivity` calls `commandCentralBack` and leaves the app when it
 * answers false. Otherwise the dialog that was opened last is asked to close, as by Escape, so one that
 * is at work can refuse. The access dialog is never closed: nothing behind it works without access.
 */
export function wireBackButton(): void {
  /** The open dialogs, in the order they were opened. */
  const open = new Set<HTMLDialogElement>();
  new MutationObserver((changes) => {
    for (const { target } of changes) {
      if (!(target instanceof HTMLDialogElement)) continue;
      open.delete(target);
      if (target.open) open.add(target);
    }
  }).observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['open'],
  });
  Object.assign(window, {
    commandCentralBack(): boolean {
      const last = [...open].at(-1);
      if (!last || last.id === 'pair-dialog') return false;
      last.requestClose();
      return true;
    },
  });
}
