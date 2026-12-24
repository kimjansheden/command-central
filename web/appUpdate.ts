import { control } from './dom';
import { BRIDGE_INSTALL_PERMISSION, nativeBridge } from './transport';

/**
 * In the Android app: offers a newer version that the computer has built.
 * The app downloads it, checks its SHA-256, package, version and signing
 * certificate, and opens Android's installer, which asks before installing.
 * Outside the app this does nothing.
 */

/** A shown app asks again at most this often. */
const CHECK_INTERVAL_MS = 60_000;

/** Wires the update notice; `check` asks the computer when the app is shown. */
export function wireAppUpdate(): { check(): void } {
  const notice = control<HTMLElement>('#app-update');
  const text = control<HTMLElement>('#app-update-text');
  const install = control<HTMLButtonElement>('#app-update-install');
  const reader = control<HTMLDialogElement>('#reader');
  const readerAnchor = control('#reader-older');
  const overviewAnchor = document.createComment('Android app update');
  notice.before(overviewAnchor);
  function placeNotice() {
    if (reader.open) readerAnchor.before(notice);
    else overviewAnchor.after(notice);
  }
  new MutationObserver(placeNotice).observe(reader, {
    attributes: true,
    attributeFilter: ['open'],
  });
  let lastCheck = 0;

  install.onclick = async () => {
    const bridge = nativeBridge();
    if (!bridge) return;
    install.disabled = true;
    text.textContent = 'Laddar ner och kontrollerar den nya versionen…';
    try {
      const { versionName } = await bridge.installUpdate();
      text.textContent = `Bekräfta installationen av version ${versionName} i Android. Öppna sedan appen igen.`;
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String(error.code)
          : '';
      text.textContent =
        code === BRIDGE_INSTALL_PERMISSION
          ? 'Tillåt att Command Central installerar appar, gå tillbaka hit och tryck Installera igen.'
          : 'Uppdateringen kunde inte hämtas eller kontrolleras. Försök igen om en stund.';
    } finally {
      install.disabled = false;
      // What came of it stays to be read before the offer is asked for again.
      lastCheck = Date.now();
    }
  };

  return {
    check() {
      const bridge = nativeBridge();
      // A download can outlast the interval, and its progress is what the notice should show.
      if (install.disabled) return;
      if (!bridge || Date.now() - lastCheck < CHECK_INTERVAL_MS) return;
      lastCheck = Date.now();
      void bridge
        .checkUpdate()
        .then((offer) => {
          if (install.disabled || !offer.available || !offer.versionName)
            return;
          text.textContent = `Version ${offer.versionName} av appen finns (du har ${offer.installed}).`;
          notice.hidden = false;
        })
        // A locked phone or an unreachable computer offers nothing until the next check.
        .catch(() => undefined);
    },
  };
}
