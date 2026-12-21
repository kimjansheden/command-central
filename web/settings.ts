import './desktopBridge';
import { control } from './dom';
import { orderRequest } from './orderApi';
import type { OrderLocation } from '../shared/orders';

/** The register folder is chosen here and persisted by the server in its settings file. */
export function wireSettings(onRegisterMoved: () => void): void {
  const dialog = control<HTMLDialogElement>('#settings-dialog');
  const input = control<HTMLInputElement>('#settings-register');
  const status = control('#settings-status');
  const browse = control<HTMLButtonElement>('#settings-browse');
  const save = control<HTMLButtonElement>('#settings-save');
  browse.disabled = !window.commandCentral;
  if (!window.commandCentral)
    browse.title = 'Mappväljaren finns i skrivbordsappen; skriv sökvägen här.';
  control('#open-settings').onclick = () => {
    input.value = control('#register-directory').textContent?.trim() ?? '';
    if (input.value === '—') input.value = '';
    status.textContent = '';
    dialog.showModal();
  };
  control('#settings-close').onclick = () => dialog.close();
  browse.onclick = () => {
    void window.commandCentral
      ?.chooseFolder('register')
      .then((selected) => {
        if (selected) input.value = selected;
      })
      .catch((error: unknown) => {
        status.textContent = String(error);
      });
  };
  control<HTMLFormElement>('#settings-form').onsubmit = (event) => {
    event.preventDefault();
    save.disabled = true;
    status.textContent = 'Sparar…';
    void orderRequest<OrderLocation>({
      kind: 'location',
      directory: input.value.trim(),
    })
      .then((result) => {
        control('#register-directory').textContent = result.directory;
        status.textContent = result.copied
          ? 'Sparat. Registret kopierades till mappen; det tidigare ligger kvar.'
          : 'Sparat. Registret i mappen används.';
        onRegisterMoved();
      })
      .catch((error: unknown) => {
        status.textContent = String(error);
      })
      .finally(() => {
        save.disabled = false;
      });
  };
}
