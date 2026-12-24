/**
 * Every API call from the dashboard goes through `api`. On the computer it is
 * a plain same-origin fetch. In the Android app the native `CommandCentral`
 * plugin performs the call and signs it with the phone's non-exportable key;
 * a phone browser without the app has no key, so the phone's entrance refuses
 * its calls.
 */

export type ApiResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

type NativeBridge = {
  /** Sends and signs one request to `path`, relative to the page's URL, and gives up after `timeoutMs` of silence. */
  request(options: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: string;
    timeoutMs?: number;
  }): Promise<{ status: number; body: string }>;
  /** The phone's public key: P-256, SPKI DER, base64. */
  publicKey(): Promise<{ publicKey: string }>;
  /** Scans a QR code with the phone's camera; `text` is its content. */
  scanCode(): Promise<{ text: string }>;
  /** Registers a Titan natively: WebAuthn creation options in, the registration response out, as JSON. */
  createCredential(options: {
    requestJson: string;
  }): Promise<{ responseJson: string }>;
  /** Logs in with a Titan natively: WebAuthn request options in, the assertion out, as JSON. */
  getCredential(options: {
    requestJson: string;
  }): Promise<{ responseJson: string }>;
  /** Whether the computer offers a newer version of the app. */
  checkUpdate(): Promise<{
    available: boolean;
    installed: string;
    versionName?: string;
  }>;
  /** Downloads and verifies the offered version and opens the system installer. */
  installUpdate(): Promise<{ versionName: string }>;
};

/** The error code the app's plugin rejects with when the user cancels a ceremony. */
export const BRIDGE_CANCELLED = 'CANCELLED';
/** The plugin's rejection when Android must first allow this app to install updates. */
export const BRIDGE_INSTALL_PERMISSION = 'INSTALL_PERMISSION';

/** The app's signing bridge, or null outside the app. */
export function nativeBridge(): NativeBridge | null {
  const capacitor = (
    window as { Capacitor?: { Plugins?: Record<string, unknown> } }
  ).Capacitor;
  const plugin = capacitor?.Plugins?.['CommandCentral'];
  return plugin ? (plugin as NativeBridge) : null;
}

type ApiInit = {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  keepalive?: boolean;
};

/**
 * A read is answered in seconds, so a longer silence means that its answer was lost. Only the list can wait
 * longer, behind another client's action; it is then asked for again.
 */
const READ_LIMIT_MS = 30_000;
/** The server gives a provider's CLI 30 seconds to list its models, after up to 20 to find Gemini's in WSL. */
const CATALOG_LIMIT_MS = 60_000;

/**
 * How long a read may take, by its path or its action. A lost answer would otherwise stop every later
 * refresh. Anything else changes something and can rightly take minutes, so it has no limit here.
 */
const TIME_LIMITS_MS: Readonly<Record<string, number>> = {
  'api/snapshot': READ_LIMIT_MS,
  'api/health': READ_LIMIT_MS,
  'api/session': READ_LIMIT_MS,
  conversation: READ_LIMIT_MS,
  search: READ_LIMIT_MS,
  image: READ_LIMIT_MS,
  'provider-models': CATALOG_LIMIT_MS,
  'provider-skills': READ_LIMIT_MS,
  'chat-settings': READ_LIMIT_MS,
  'lifecycle-progress': READ_LIMIT_MS,
};

function timeLimit(path: string, init: ApiInit): number | undefined {
  if (path !== 'api/action') return TIME_LIMITS_MS[path];
  const { action } = JSON.parse(init.body ?? '{}') as { action?: string };
  return TIME_LIMITS_MS[action ?? ''];
}

/** Calls the Command Central API at a path relative to the page, such as `api/snapshot`. */
export async function api(
  path: string,
  init: ApiInit = {},
): Promise<ApiResponse> {
  const bridge = nativeBridge();
  const limit = timeLimit(path, init);
  if (!bridge)
    return fetch(path, {
      cache: 'no-store',
      ...init,
      ...(limit && {
        signal: AbortSignal.any([
          AbortSignal.timeout(limit),
          ...(init.signal ? [init.signal] : []),
        ]),
      }),
    });
  const reply = await bridge.request({
    method: init.method ?? 'GET',
    path,
    headers: init.headers ?? {},
    body: init.body ?? '',
    ...(limit && { timeoutMs: limit }),
  });
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    json: () => Promise.resolve(JSON.parse(reply.body) as unknown),
  };
}

/** Posts JSON to the API. */
export function postJson(
  path: string,
  value: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResponse> {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(value),
  });
}
