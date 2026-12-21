import { control, text } from './dom';

/**
 * The computer side of phone access: issue a pairing code with its QR code,
 * list paired phones and Titan keys, unpair a phone and remove a Titan. Shown
 * only when the local server reports phone access as enabled; the phone's own
 * entrance never serves these routes.
 */

type Device = {
  id: string;
  label: string;
  fingerprint: string;
  pairedAtMs: number;
  approved: boolean;
  unlockedUntilMs: number | null;
};
type Titan = {
  id: string;
  label: string;
  createdAtMs: number;
  lastUsedAtMs: number | null;
};
type Access = {
  enabled: boolean;
  devices: Device[];
  titans: Titan[];
  unavailable?: string;
};

function isAccess(value: unknown): value is Access {
  return (
    typeof value === 'object' &&
    value !== null &&
    'enabled' in value &&
    typeof value.enabled === 'boolean' &&
    'devices' in value &&
    Array.isArray(value.devices) &&
    'titans' in value &&
    Array.isArray(value.titans)
  );
}

/** How often the open dialog reads the phone and Titan lists again. */
const LIST_POLL_MS = 3000;

function day(value: number): string {
  return new Date(value).toLocaleDateString('sv-SE', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

async function post(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

/** Parses the server's QR SVG into a node; the markup comes from this server only. */
function qrNode(svg: string): Node | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = parsed.documentElement;
  return root.nodeName === 'svg' ? document.importNode(root, true) : null;
}

/** Shows the Koppla telefon button when phone access is enabled, and wires its dialog. */
export async function wireDeviceAccess(): Promise<void> {
  const button = control<HTMLButtonElement>('#pair-phone');
  const dialog = control<HTMLDialogElement>('#devices-dialog');
  const label = control<HTMLInputElement>('#device-label');
  const create = control<HTMLButtonElement>('#create-pairing');
  const qr = control<HTMLElement>('#pairing-qr');
  const details = control<HTMLElement>('#pairing-details');
  const devices = control<HTMLUListElement>('#device-list');
  const titans = control<HTMLUListElement>('#titan-list');
  const status = control<HTMLElement>('#devices-status');

  type RowAction = { label: string; path: string; danger: boolean };

  /** One list row whose buttons post the item's id and then reload the lists. */
  function row(
    description: string,
    id: string,
    actions: RowAction[],
    failure: string,
  ): HTMLLIElement {
    const item = text('li', '');
    const buttons = actions.map((action) => {
      const button = text('button', action.label);
      button.type = 'button';
      button.className = action.danger ? 'quiet danger' : 'primary';
      button.onclick = async () => {
        try {
          await post(action.path, { id });
          await load();
        } catch {
          status.textContent = failure;
        }
      };
      return button;
    });
    item.append(text('span', description), ...buttons);
    return item;
  }

  async function load(): Promise<boolean> {
    const response = await fetch('api/remote', { cache: 'no-store' });
    if (!response.ok) return false;
    const value: unknown = await response.json();
    if (!isAccess(value) || !value.enabled) return false;
    create.disabled = Boolean(value.unavailable);
    if (value.unavailable) status.textContent = value.unavailable;
    devices.replaceChildren(
      ...value.devices.map((device) =>
        row(
          `${device.label} · kod ${device.fingerprint} · kopplad ${day(device.pairedAtMs)} · ${
            !device.approved
              ? 'väntar på godkännande: jämför koden med telefonen'
              : device.unlockedUntilMs
                ? `upplåst till ${day(device.unlockedUntilMs)}`
                : 'låst'
          }`,
          device.id,
          [
            ...(device.approved
              ? []
              : [
                  {
                    label: 'Godkänn',
                    path: 'api/remote/approve',
                    danger: false,
                  },
                ]),
            { label: 'Spärra', path: 'api/remote/revoke', danger: true },
          ],
          'Ändringen kunde inte bekräftas. Försök igen.',
        ),
      ),
    );
    if (!value.devices.length)
      devices.replaceChildren(text('li', 'Ingen telefon är kopplad.'));
    titans.replaceChildren(
      ...value.titans.map((titan) =>
        row(
          `${titan.label} · registrerad ${day(titan.createdAtMs)} · ${
            titan.lastUsedAtMs
              ? `senast använd ${day(titan.lastUsedAtMs)}`
              : 'inte använd än'
          }`,
          titan.id,
          [{ label: 'Ta bort', path: 'api/remote/remove-titan', danger: true }],
          'Nyckeln kunde inte tas bort. Försök igen.',
        ),
      ),
    );
    if (!value.titans.length)
      titans.replaceChildren(
        text(
          'li',
          'Ingen Titan är registrerad. Den första registreras i telefonen direkt efter kopplingen.',
        ),
      );
    return true;
  }

  create.onclick = async () => {
    status.textContent = '';
    try {
      const value = (await post('api/remote/pairing', {
        label: label.value.trim() || 'Telefon',
      })) as { code: string; qrSvg: string; expiresAtMs: number };
      const node = qrNode(value.qrSvg);
      qr.replaceChildren(...(node ? [node] : []));
      details.replaceChildren(
        text(
          'p',
          `Skanna QR-koden med telefonen. Koden fungerar en gång och gäller till ${new Date(value.expiresAtMs).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}.`,
        ),
        text('code', value.code),
      );
    } catch {
      status.textContent = 'Kunde inte skapa en kod. Försök igen.';
    }
  };
  // A phone that redeems the code appears, waiting for Godkänn, without reopening the dialog.
  let refresh: number | undefined;
  button.onclick = async () => {
    qr.replaceChildren();
    details.replaceChildren();
    status.textContent = '';
    await load().catch(() => false);
    dialog.showModal();
    refresh = window.setInterval(
      () => void load().catch(() => false),
      LIST_POLL_MS,
    );
  };
  dialog.addEventListener('close', () => window.clearInterval(refresh));
  control<HTMLButtonElement>('#devices-close').onclick = () => dialog.close();
  button.hidden = !(await load().catch(() => false));
}
