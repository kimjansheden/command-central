import { control } from './dom';
import {
  api,
  BRIDGE_CANCELLED,
  nativeBridge,
  postJson,
  type ApiResponse,
} from './transport';

/**
 * The phone side of access, shown while the phone's entrance refuses the
 * snapshot. Only the Android app can sign requests and perform Titan logins,
 * so outside it the page only says to use the app. In the app, in order:
 * 1. Not paired: scan the computer's QR code in the app (or type its code)
 *    and redeem it with the phone's key.
 * 2. Not approved: wait while the computer compares the key's fingerprint.
 * 3. No Titan yet: register one within ten minutes of approval.
 * 4. Locked: log in with the Titan; that unlocks the phone for seven days.
 * After an unlock with only one Titan registered, it offers a spare key.
 * The pairing code never passes through a web page or a link.
 */

/** The phone's entrance refused a call, for the reason in the message. */
export class PhoneRefused extends Error {}

/**
 * Why the phone's entrance refused a call, before anything was done; empty when it did not. The user
 * may read it after an unlock.
 */
export function entranceRefusal({ status }: ApiResponse): string {
  if (status === 423) return 'Telefonen var låst.';
  // Not paired, or signed at a time too far from the computer's: the access dialog says which.
  if (status === 401) return 'Datorn godtog inte telefonens anrop.';
  return '';
}

/** Opens the access dialog, once it is wired; for a refusal outside the page's own reads and actions. */
export let showPhoneAccess: () => void = () => undefined;

type Status = {
  fingerprint: string;
  approved: boolean;
  titans: number;
  unlockedUntilMs: number | null;
  canRegisterTitan: boolean;
};

/** What the entrance says about this phone: its status, that its clock is wrong, or null when it is not paired. */
type Answer = Status | 'clock' | null;

/** How often a phone waiting for approval asks again. */
const APPROVAL_POLL_MS = 3000;

const CODE = /^[0-9a-f]{48}$/;
const HOLD =
  'Håll Titan mot telefonens baksida och ange PIN-koden. Ta inte bort nyckeln förrän sidan säger att den är klar, cirka 15 sekunder.';

/** The pairing code inside a scanned QR code (`…#pair=<code>`) or typed alone. */
export function pairingCode(text: string): string {
  const value = text.trim().toLowerCase();
  if (CODE.test(value)) return value;
  const match = /#pair=([0-9a-f]{48})$/.exec(value);
  return match?.[1] ?? '';
}

function isStatus(value: unknown): value is Status {
  return (
    typeof value === 'object' &&
    value !== null &&
    'titans' in value &&
    typeof value.titans === 'number' &&
    'approved' in value &&
    typeof value.approved === 'boolean' &&
    'fingerprint' in value &&
    typeof value.fingerprint === 'string' &&
    'canRegisterTitan' in value &&
    typeof value.canRegisterTitan === 'boolean'
  );
}

/** Explains a failed Titan ceremony the way the user can act on it. */
function ceremonyError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : '';
  if (code === BRIDGE_CANCELLED)
    return 'Nyckeln användes inte, eller så avbröts det. Försök igen.';
  return 'Nyckeln kunde inte användas. Håll den stilla mot telefonens baksida hela tiden och försök igen.';
}

/** The entrance refuses a paired phone's signature when its time is too far from the computer's. */
async function clocksDiffer(response: ApiResponse): Promise<boolean> {
  try {
    const { error } = (await response.json()) as { error?: unknown };
    return error === 'Not signed';
  } catch {
    return false;
  }
}

function stepFor(answer: Answer) {
  if (!answer) return 'code';
  if (answer === 'clock') return 'clock';
  if (!answer.approved) return 'approval';
  if (answer.unlockedUntilMs !== null) return 'unlocked';
  if (answer.titans) return 'login';
  return answer.canRegisterTitan ? 'register' : 'expired';
}

/**
 * Wires the access dialog. `show` opens it at the right step, `close` ends it once the entrance has
 * answered, and `onReady` runs once unlocked.
 */
export function wirePhoneAccess(onReady: () => void): {
  show(): void;
  close(): void;
} {
  const dialog = control<HTMLDialogElement>('#pair-dialog');
  const title = control<HTMLElement>('#pair-title');
  const hint = control<HTMLElement>('#pair-hint');
  const codeStep = control<HTMLElement>('#pair-code-step');
  const scan = control<HTMLButtonElement>('#pair-scan');
  const input = control<HTMLInputElement>('#pair-code');
  const submit = control<HTMLButtonElement>('#pair-submit');
  const titanStep = control<HTMLButtonElement>('#titan-action');
  const done = control<HTMLButtonElement>('#titan-done');
  const status = control<HTMLElement>('#pair-status');
  /** The step shown; none before the entrance has answered for an opened dialog. */
  let step: ReturnType<typeof stepFor> | 'spare' | undefined;

  /** The user is offered a spare key or waits for a step of their own, which decides what comes next. */
  const occupied = () =>
    step === 'spare' || titanStep.disabled || submit.disabled;

  function showOnly(...visible: HTMLElement[]): void {
    for (const element of [codeStep, titanStep, done])
      element.hidden = !visible.includes(element);
  }

  async function readStatus(): Promise<Answer> {
    const response = await api('api/session');
    if (response.status === 401)
      return (await clocksDiffer(response)) ? 'clock' : null;
    const value = await response.json();
    if (!isStatus(value)) throw new Error('Invalid status');
    return value;
  }

  function present(
    current: Answer,
    next: typeof step = stepFor(current),
  ): void {
    step = next;
    status.textContent = '';
    if (!current) {
      title.textContent = 'Koppla den här telefonen';
      hint.textContent =
        'Välj Koppla telefon i Command Central på datorn och skanna QR-koden här, eller skriv in koden.';
      input.value = '';
      showOnly(codeStep);
      return;
    }
    if (current === 'clock') {
      title.textContent = 'Klockorna går olika';
      hint.textContent =
        'Telefonen är fortfarande kopplad, men dess klocka och datorns skiljer sig för mycket. Ställ in automatisk tid på båda. Appen fortsätter av sig själv när klockorna stämmer.';
      showOnly();
      return;
    }
    if (!current.approved) {
      title.textContent = 'Godkänn telefonen på datorn';
      hint.textContent = `Telefonen är kopplad men måste godkännas under Koppla telefon på datorn. Kontrollera att datorn visar samma kod: ${current.fingerprint}`;
      showOnly();
      window.setTimeout(() => {
        if (dialog.open && step === 'approval')
          void readStatus()
            .then((next) => present(next))
            .catch(() => present(current));
      }, APPROVAL_POLL_MS);
      return;
    }
    if (step === 'spare') {
      title.textContent = 'Lägg till en reservnyckel';
      hint.textContent = `Du kan registrera en andra Titan nu, ifall den första kommer bort. ${HOLD}`;
      titanStep.textContent = 'Registrera reservnyckel';
      showOnly(titanStep, done);
      return;
    }
    if (step === 'unlocked') {
      dialog.close();
      onReady();
      return;
    }
    if (step === 'expired') {
      title.textContent = 'Koppla om telefonen';
      hint.textContent =
        'Titan måste registreras inom tio minuter efter godkännandet. Skapa en ny kod under Koppla telefon på datorn och skanna den här.';
      input.value = '';
      showOnly(codeStep);
      return;
    }
    if (step === 'register') {
      title.textContent = 'Registrera din Titan';
      hint.textContent = `Telefonen är godkänd. Registrera nu den Titan som ska låsa upp den. ${HOLD}`;
      titanStep.textContent = 'Registrera Titan';
      showOnly(titanStep);
      return;
    }
    title.textContent = 'Lås upp med Titan';
    hint.textContent = HOLD;
    titanStep.textContent = 'Lås upp';
    showOnly(titanStep);
  }

  async function pair(code: string): Promise<void> {
    const bridge = nativeBridge();
    if (!bridge || !CODE.test(code)) {
      status.textContent = 'Koden ska vara 48 tecken, siffror och a–f.';
      return;
    }
    submit.disabled = true;
    scan.disabled = true;
    status.textContent = 'Kopplar…';
    try {
      const { publicKey } = await bridge.publicKey();
      const response = await postJson('api/pair', { code, publicKey });
      if (!response.ok) {
        status.textContent = (await clocksDiffer(response))
          ? 'Telefonens och datorns klockor skiljer sig för mycket. Ställ in automatisk tid på båda och försök igen.'
          : 'Koden är ogiltig eller har gått ut. Skapa en ny kod på datorn.';
        return;
      }
      present(await readStatus());
    } catch {
      status.textContent = 'Datorn svarar inte. Försök igen om en stund.';
    } finally {
      submit.disabled = false;
      scan.disabled = false;
    }
  }

  /** Runs one native Titan ceremony on options fetched from `optionsPath`. */
  async function ceremony(
    optionsPath: string,
    kind: 'create' | 'get',
  ): Promise<unknown> {
    const bridge = nativeBridge();
    const options = await postJson(optionsPath, {});
    if (!bridge || !options.ok) return null;
    const requestJson = JSON.stringify(await options.json());
    const { responseJson } =
      kind === 'create'
        ? await bridge.createCredential({ requestJson })
        : await bridge.getCredential({ requestJson });
    return JSON.parse(responseJson) as unknown;
  }

  async function register(): Promise<boolean> {
    const response = await ceremony('api/titan/register/options', 'create');
    if (!response) {
      status.textContent =
        'Nyckeln kan inte registreras nu. Koppla om telefonen från datorn.';
      return false;
    }
    const saved = await postJson('api/titan/register', {
      response,
      label: step === 'spare' ? 'Reserv-Titan' : 'Titan',
    });
    if (!saved.ok) {
      status.textContent =
        'Nyckeln godtogs inte. Använd en Titan med PIN, inte en synkad nyckel.';
      return false;
    }
    return true;
  }

  async function login(): Promise<Status | null> {
    const response = await ceremony('api/titan/login/options', 'get');
    if (!response) throw new Error('No options');
    const result = await postJson('api/titan/login', { response });
    if (!result.ok) {
      status.textContent = 'Inloggningen godkändes inte. Försök igen.';
      return null;
    }
    const value = await result.json();
    return isStatus(value) ? value : null;
  }

  scan.onclick = async () => {
    const bridge = nativeBridge();
    if (!bridge) return;
    try {
      const code = pairingCode((await bridge.scanCode()).text);
      if (!code) {
        status.textContent =
          'QR-koden var inte en kopplingskod från Command Central.';
        return;
      }
      await pair(code);
    } catch {
      status.textContent = 'Skanningen avbröts. Försök igen.';
    }
  };
  submit.onclick = () => void pair(pairingCode(input.value));
  done.onclick = () => {
    dialog.close();
    onReady();
  };
  titanStep.onclick = async () => {
    titanStep.disabled = true;
    status.textContent = 'Väntar på nyckeln…';
    try {
      if (step === 'login') {
        const unlocked = await login();
        if (!unlocked) return;
        if (unlocked.titans < 2 && unlocked.canRegisterTitan)
          present(unlocked, 'spare');
        else present(unlocked);
        return;
      }
      if (!(await register())) return;
      if (step === 'spare') {
        dialog.close();
        onReady();
        return;
      }
      present(await readStatus());
    } catch (error) {
      status.textContent = ceremonyError(error);
    } finally {
      titanStep.disabled = false;
    }
  };

  function show(): void {
    if (!dialog.open) {
      // What an earlier opening ended with says nothing about this one.
      step = undefined;
      title.textContent = 'Kontrollerar åtkomsten…';
      hint.textContent = status.textContent = '';
      showOnly();
      dialog.showModal();
    }
    if (!nativeBridge()) {
      title.textContent = 'Använd Command Central-appen';
      hint.textContent =
        'Telefonen styr Command Central bara genom appen, som har telefonens egen nyckel. Öppna appen och skanna QR-koden där.';
      showOnly();
      return;
    }
    void readStatus()
      .then((current) => {
        // Every refresh of a locked page comes here; a step already shown keeps its code and message.
        if (!occupied() && stepFor(current) !== step) present(current);
      })
      .catch(() => {
        if (!step)
          status.textContent = 'Datorn svarar inte. Försök igen om en stund.';
      });
  }
  showPhoneAccess = show;

  return {
    show,
    close() {
      if (!occupied()) dialog.close();
    },
  };
}
