import { expect, it } from 'vitest';
import {
  FUTURE_SKEW_MS,
  parsePublicKey,
  SIGNATURE_WINDOW_MS,
  SignatureVerifier,
} from './requestSignature';
import { SoftPhone } from './__fixtures__/softKeys';

const START = 1_800_000_000_000;

function setup() {
  let nowMs = START;
  const verifier = new SignatureVerifier(() => nowMs, START);
  const phone = new SoftPhone();
  const key = parsePublicKey(phone.publicKey)!;
  const check = (headers: Record<string, string>, path = 'api/snapshot') =>
    verifier.verify(
      key,
      phone.deviceId,
      {
        device: headers['X-CC-Device'],
        time: headers['X-CC-Time'],
        nonce: headers['X-CC-Nonce'],
        signature: headers['X-CC-Signature'],
      },
      'GET',
      path,
      Buffer.alloc(0),
    );
  return {
    phone,
    check,
    advance: (ms: number) => {
      nowMs += ms;
    },
    at: () => nowMs,
  };
}

it('accepts a fresh signature once', () => {
  const { phone, check, at } = setup();
  const headers = phone.headers('GET', 'api/snapshot', '', at());
  expect(check(headers)).toBe(true);
  expect(check(headers)).toBe(false);
});

it('refuses a time too far ahead, too old, or from before the server started', () => {
  const { phone, check, at } = setup();
  expect(
    check(phone.headers('GET', 'api/snapshot', '', at() + FUTURE_SKEW_MS + 1)),
  ).toBe(false);
  expect(
    check(
      phone.headers('GET', 'api/snapshot', '', at() - SIGNATURE_WINDOW_MS - 1),
    ),
  ).toBe(false);
  expect(check(phone.headers('GET', 'api/snapshot', '', START - 1))).toBe(
    false,
  );
});

it('does not spend a nonce on a bad signature, and forgets nonces after the window', () => {
  const { phone, check, at, advance } = setup();
  const nonce = 'f'.repeat(32);
  const good = phone.headers('GET', 'api/snapshot', '', at(), nonce);
  expect(check({ ...good, 'X-CC-Signature': 'AAAA' })).toBe(false);
  expect(check(good, 'api/other')).toBe(false);
  expect(check(good)).toBe(true);
  advance(SIGNATURE_WINDOW_MS + 1);
  expect(check(good)).toBe(false);
  expect(check(phone.headers('GET', 'api/snapshot', '', at(), nonce))).toBe(
    true,
  );
});

it('accepts only P-256 public keys', () => {
  expect(parsePublicKey(new SoftPhone().publicKey)).not.toBeNull();
  expect(parsePublicKey('bm90LWEta2V5')).toBeNull();
  expect(parsePublicKey('not base64!')).toBeNull();
});
