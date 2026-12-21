import {
  createHash,
  createPublicKey,
  verify,
  type KeyObject,
} from 'node:crypto';

/**
 * Signed phone requests. The phone holds a non-exportable P-256 key and signs
 * every API call; the server verifies it against the public key registered at
 * pairing. A captured request cannot be replayed: it must be fresh, carry a
 * nonce not seen before, and be newer than the server process.
 *
 * Signed text, one field per line:
 *   CC1, METHOD, path relative to the public URL (for example `api/action`,
 *   with any query), time in epoch milliseconds, nonce, SHA-256 of the body in hex.
 * Signature: ECDSA P-256 with SHA-256, DER encoded, base64 in `X-CC-Signature`.
 */

export const SIGNATURE_WINDOW_MS = 60_000;
/** How far ahead of the server's clock a phone's time may be. */
export const FUTURE_SKEW_MS = 5_000;
const NONCE = /^[0-9a-f]{32}$/;
const MAX_NONCES_PER_DEVICE = 10_000;

export type SignedHeaders = {
  device: string | undefined;
  time: string | undefined;
  nonce: string | undefined;
  signature: string | undefined;
};

/** The text a phone signs for one request. */
export function signedText(
  method: string,
  path: string,
  timeMs: number,
  nonce: string,
  body: Buffer,
): string {
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return ['CC1', method, path, String(timeMs), nonce, bodyHash].join('\n');
}

/** Parses a phone's public key; only P-256 keys in SPKI DER, base64, are accepted. */
export function parsePublicKey(spkiBase64: string): KeyObject | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(spkiBase64) || spkiBase64.length > 400)
    return null;
  try {
    const key = createPublicKey({
      key: Buffer.from(spkiBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return key.asymmetricKeyType === 'ec' &&
      key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
      ? key
      : null;
  } catch {
    return null;
  }
}

/** A device's id: base64url SHA-256 of its public key, so phone and server derive it alike. */
export function deviceIdFor(spkiBase64: string): string {
  return createHash('sha256')
    .update(Buffer.from(spkiBase64, 'base64'))
    .digest('base64url');
}

export class SignatureVerifier {
  private readonly seen = new Map<string, Map<string, number>>();

  /**
   * @param startedAtMs requests signed before this time are refused, so the
   *   nonces forgotten by a restart cannot be replayed.
   */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly startedAtMs: number = now(),
  ) {}

  /**
   * True when `headers` carry a fresh, unused, valid signature by `key` over
   * this request. A nonce is spent only by a valid signature.
   */
  /**
   * Cheap checks that need no key or body: well-formed headers, a time inside
   * the window and after the server started, and a nonce not yet spent. Lets
   * the server refuse junk before reading a body or verifying a signature.
   */
  plausible(deviceId: string, headers: SignedHeaders): boolean {
    const { time, nonce, signature } = headers;
    if (!time || !nonce || !signature || !/^\d{13}$/.test(time)) return false;
    if (!NONCE.test(nonce) || signature.length > 200) return false;
    const timeMs = Number(time);
    const now = this.now();
    if (now - timeMs > SIGNATURE_WINDOW_MS) return false;
    if (timeMs - now > FUTURE_SKEW_MS) return false;
    if (timeMs < this.startedAtMs) return false;
    const spentUntil = this.seen.get(deviceId)?.get(nonce);
    return spentUntil === undefined || spentUntil < now;
  }

  /**
   * True when `headers` carry a fresh, unused, valid signature by `key` over
   * this request. Only a valid signature spends a nonce or takes memory.
   */
  verify(
    key: KeyObject,
    deviceId: string,
    headers: SignedHeaders,
    method: string,
    path: string,
    body: Buffer,
  ): boolean {
    if (!this.plausible(deviceId, headers)) return false;
    const timeMs = Number(headers.time);
    const nonce = headers.nonce ?? '';
    let valid = false;
    try {
      valid = verify(
        'sha256',
        Buffer.from(signedText(method, path, timeMs, nonce, body)),
        { key, dsaEncoding: 'der' },
        Buffer.from(headers.signature ?? '', 'base64'),
      );
    } catch {
      return false;
    }
    return valid && this.spend(deviceId, nonce, timeMs);
  }

  /** Records a spent nonce until it can no longer be inside the window. */
  private spend(deviceId: string, nonce: string, timeMs: number): boolean {
    const now = this.now();
    for (const [id, nonces] of this.seen) {
      for (const [seen, expiresAtMs] of nonces)
        if (expiresAtMs < now) nonces.delete(seen);
      if (!nonces.size) this.seen.delete(id);
    }
    const nonces = this.seen.get(deviceId) ?? new Map<string, number>();
    if (nonces.size >= MAX_NONCES_PER_DEVICE) return false;
    nonces.set(nonce, timeMs + SIGNATURE_WINDOW_MS);
    this.seen.set(deviceId, nonces);
    return true;
  }
}
