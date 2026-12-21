import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import { deviceIdFor, signedText } from '../requestSignature';

/**
 * Software stand-ins for the phone's signing key and a Titan security key, so
 * pairing, signed requests and WebAuthn ceremonies run end to end in tests.
 * Every key here is generated per test; nothing is a real credential.
 */

// ------------------------------------------------------------ minimal CBOR

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function head(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 0x100) return Buffer.from([(major << 5) | 24, length]);
  const out = Buffer.alloc(3);
  out[0] = (major << 5) | 25;
  out.writeUInt16BE(length, 1);
  return out;
}

function cbor(value: Cbor): Buffer {
  if (typeof value === 'number')
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const text = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, text.length), text]);
  }
  if (value instanceof Uint8Array)
    return Buffer.concat([head(2, value.length), Buffer.from(value)]);
  const parts = [head(5, value.size)];
  for (const [key, item] of value) parts.push(cbor(key), cbor(item));
  return Buffer.concat(parts);
}

// ------------------------------------------------------------------ phone

/** A paired phone: signs requests the way the Android app does. */
export class SoftPhone {
  readonly publicKey: string;
  readonly deviceId: string;
  private readonly privateKey: KeyObject;

  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64');
    this.deviceId = deviceIdFor(this.publicKey);
  }

  /** Signature headers for one request; `path` is relative to the public URL. */
  headers(
    method: string,
    path: string,
    body: string,
    timeMs: number = Date.now(),
    nonce: string = randomBytes(16).toString('hex'),
  ): Record<string, string> {
    const text = signedText(method, path, timeMs, nonce, Buffer.from(body));
    return {
      'X-CC-Device': this.deviceId,
      'X-CC-Time': String(timeMs),
      'X-CC-Nonce': nonce,
      'X-CC-Signature': sign('sha256', Buffer.from(text), {
        key: this.privateKey,
        dsaEncoding: 'der',
      }).toString('base64'),
    };
  }
}

// ------------------------------------------------------------------ Titan

const UP = 0x01;
const UV = 0x04;
const BE = 0x08;
const BS = 0x10;
const AT = 0x40;

type CreationOptions = { challenge: string; rp: { id?: string } };
type RequestOptions = { challenge: string; rpId?: string };

/**
 * A WebAuthn authenticator in software. By default it behaves like a Titan:
 * device-bound, PIN verified, no attestation. Flags let a test present a
 * synced passkey, a missing PIN or another site's origin.
 */
export class SoftTitan {
  readonly credentialId = randomBytes(32);
  private readonly key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  private counter = 0;

  constructor(
    private readonly options: {
      origin: string;
      verifiesUser?: boolean;
      backedUp?: boolean;
    },
  ) {}

  get id(): string {
    return this.credentialId.toString('base64url');
  }

  private flags(extra: number): number {
    return (
      UP |
      (this.options.verifiesUser === false ? 0 : UV) |
      (this.options.backedUp ? BE | BS : 0) |
      extra
    );
  }

  private authData(rpId: string, extra: number, tail = Buffer.alloc(0)) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    return Buffer.concat([
      createHash('sha256').update(rpId).digest(),
      Buffer.from([this.flags(extra)]),
      counter,
      tail,
    ]);
  }

  private clientData(type: string, challenge: string): Buffer {
    return Buffer.from(
      JSON.stringify({
        type,
        challenge,
        origin: this.options.origin,
        crossOrigin: false,
      }),
    );
  }

  /** Answers `navigator.credentials.create` with the given options. */
  create(options: CreationOptions): Record<string, unknown> {
    const jwk = this.key.publicKey.export({ format: 'jwk' });
    const cose = cbor(
      new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x ?? '', 'base64url')],
        [-3, Buffer.from(jwk.y ?? '', 'base64url')],
      ]),
    );
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(this.credentialId.length);
    const authData = this.authData(
      options.rp.id ?? '',
      AT,
      Buffer.concat([Buffer.alloc(16), idLength, this.credentialId, cose]),
    );
    const attestation = cbor(
      new Map<Cbor, Cbor>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      response: {
        clientDataJSON: this.clientData(
          'webauthn.create',
          options.challenge,
        ).toString('base64url'),
        attestationObject: attestation.toString('base64url'),
        transports: ['nfc', 'usb'],
      },
      clientExtensionResults: {},
    };
  }

  /** Answers `navigator.credentials.get` with the given options. */
  get(options: RequestOptions): Record<string, unknown> {
    this.counter += 1;
    const authData = this.authData(options.rpId ?? '', 0);
    const clientData = this.clientData('webauthn.get', options.challenge);
    const signature = sign(
      'sha256',
      Buffer.concat([
        authData,
        createHash('sha256').update(clientData).digest(),
      ]),
      { key: this.key.privateKey, dsaEncoding: 'der' },
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      response: {
        clientDataJSON: clientData.toString('base64url'),
        authenticatorData: authData.toString('base64url'),
        signature: signature.toString('base64url'),
      },
      clientExtensionResults: {},
    };
  }
}
