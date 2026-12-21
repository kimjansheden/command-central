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
  /** Sends and signs one request to `path`, relative to the page's URL. */
  request(options: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: string;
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

/** Calls the Command Central API at a path relative to the page, such as `api/snapshot`. */
export async function api(
  path: string,
  init: ApiInit = {},
): Promise<ApiResponse> {
  const bridge = nativeBridge();
  if (!bridge)
    return fetch(path, {
      cache: 'no-store',
      ...init,
    });
  const reply = await bridge.request({
    method: init.method ?? 'GET',
    path,
    headers: init.headers ?? {},
    body: init.body ?? '',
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
