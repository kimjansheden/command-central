import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  ENROLLMENT_WINDOW_MS,
  FRESH_LOGIN_MS,
  PAIRING_TTL_MS,
  RemoteAccess,
  TITAN_SESSION_MS,
} from './remoteAccess';
import { SoftPhone, SoftTitan } from './__fixtures__/softKeys';

// Synthetic relying party; nothing resolves it.
const ORIGIN = 'https://phone.example.invalid';
const PARTY = { rpId: 'phone.example.invalid', origins: [ORIGIN] };

let dataDir: string;
let nowMs: number;
const now = () => nowMs;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'central-remote-test-'));
  nowMs = Date.now();
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

/** Pairs a phone and approves it on the computer. */
async function paired(access: RemoteAccess, phone = new SoftPhone()) {
  const { code } = await access.createPairing('Testtelefon');
  expect(await access.pair(code, phone.publicKey)).toBe(phone.deviceId);
  expect(await access.approve(phone.deviceId)).toBe(true);
  return phone;
}

async function registerTitan(
  access: RemoteAccess,
  phone: SoftPhone,
  titan = new SoftTitan({ origin: ORIGIN }),
) {
  const options = await access.registrationOptions(phone.deviceId);
  expect(options).not.toBeNull();
  return {
    titan,
    registered: await access.register(
      phone.deviceId,
      titan.create(options!),
      'Titan',
    ),
  };
}

async function loginWith(
  access: RemoteAccess,
  phone: SoftPhone,
  titan: SoftTitan,
) {
  const options = await access.loginOptions(phone.deviceId);
  expect(options).not.toBeNull();
  return access.login(phone.deviceId, titan.get(options!));
}

it('pairs a phone key once per code and keeps the phone locked until a Titan login', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const { code } = await access.createPairing('Testtelefon');
  const phone = new SoftPhone();
  expect(await access.pair(code, phone.publicKey)).toBe(phone.deviceId);
  expect(await access.pair(code, new SoftPhone().publicKey)).toBeNull();
  expect(access.deviceKey(phone.deviceId)).not.toBeNull();
  expect(access.status(phone.deviceId)).toMatchObject({
    approved: false,
    titans: 0,
    unlockedUntilMs: null,
    canRegisterTitan: false,
  });
  expect(await access.approve(phone.deviceId)).toBe(true);
  expect(await access.approve(phone.deviceId)).toBe(false);
  expect(access.status(phone.deviceId)).toMatchObject({
    approved: true,
    canRegisterTitan: true,
  });
  expect(access.unlocked(phone.deviceId)).toBe(false);
});

it('gives a phone paired with a leaked code nothing until the computer approves it', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const { titan } = await registerTitan(access, phone);
  const { code } = await access.createPairing('Läckt');
  const intruder = new SoftPhone();
  expect(await access.pair(code, intruder.publicKey)).toBe(intruder.deviceId);
  expect(await access.registrationOptions(intruder.deviceId)).toBeNull();
  expect(await access.loginOptions(intruder.deviceId)).toBeNull();
  const options = await access.loginOptions(phone.deviceId);
  expect(await access.login(intruder.deviceId, titan.get(options!))).toBeNull();
  expect(access.unlocked(intruder.deviceId)).toBe(false);
  const listed = access.devices().find((d) => d.id === intruder.deviceId);
  expect(listed?.approved).toBe(false);
  expect(listed?.fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
});

it('lets one phone neither spend nor crowd out another phone’s challenge', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const other = await paired(access);
  const { titan } = await registerTitan(access, phone);
  const options = await access.loginOptions(phone.deviceId);
  for (let n = 0; n < 150; n += 1)
    expect(await access.loginOptions(other.deviceId)).not.toBeNull();
  const answer = titan.get(options!);
  expect(await access.login(other.deviceId, answer)).toBeNull();
  expect(await access.login(phone.deviceId, answer)).not.toBeNull();
});

it('refuses an expired or malformed code and a key that is not P-256', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const { code } = await access.createPairing('Testtelefon');
  expect(await access.pair(code, 'bm90LWEta2V5')).toBeNull();
  nowMs += PAIRING_TTL_MS + 1;
  expect(await access.pair(code, new SoftPhone().publicKey)).toBeNull();
  expect(await access.pair('nope', new SoftPhone().publicKey)).toBeNull();
});

it('registers a device-bound Titan with a PIN and unlocks the phone for seven days', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const { titan, registered } = await registerTitan(access, phone);
  expect(registered).toBe(true);
  expect(access.unlocked(phone.deviceId)).toBe(false);
  expect(await loginWith(access, phone, titan)).toBe(nowMs + TITAN_SESSION_MS);
  expect(access.unlocked(phone.deviceId)).toBe(true);
  nowMs += TITAN_SESSION_MS + 1;
  expect(access.unlocked(phone.deviceId)).toBe(false);
});

it('refuses a synced passkey, a key without PIN and another site’s answer', async () => {
  for (const titan of [
    new SoftTitan({ origin: ORIGIN, backedUp: true }),
    new SoftTitan({ origin: ORIGIN, verifiesUser: false }),
    new SoftTitan({ origin: 'https://look-alike.example.invalid' }),
  ]) {
    const access = await RemoteAccess.open(dataDir, PARTY, now);
    const phone = await paired(access);
    expect((await registerTitan(access, phone, titan)).registered).toBe(false);
  }
});

it('allows the first Titan only within ten minutes of approval', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  nowMs += ENROLLMENT_WINDOW_MS + 1;
  expect(await access.registrationOptions(phone.deviceId)).toBeNull();
});

it('adds a second Titan only after a fresh login, and never a third', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const { titan } = await registerTitan(access, phone);
  expect(await access.registrationOptions(phone.deviceId)).toBeNull();
  await loginWith(access, phone, titan);
  expect((await registerTitan(access, phone)).registered).toBe(true);
  expect(access.titans()).toHaveLength(2);
  expect(await access.registrationOptions(phone.deviceId)).toBeNull();

  const later = await RemoteAccess.open(dataDir, PARTY, now);
  nowMs += FRESH_LOGIN_MS + 1;
  expect(await later.registrationOptions(phone.deviceId)).toBeNull();
});

it('spends a challenge once and refuses a replayed login', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const { titan } = await registerTitan(access, phone);
  const options = await access.loginOptions(phone.deviceId);
  const answer = titan.get(options!);
  expect(await access.login(phone.deviceId, answer)).not.toBeNull();
  expect(await access.login(phone.deviceId, answer)).toBeNull();
  await access.lock(phone.deviceId);
  const fresh = await access.loginOptions(phone.deviceId);
  const good = titan.get(fresh!);
  expect(await access.login(phone.deviceId, good)).not.toBeNull();
  expect(await access.login(phone.deviceId, good)).toBeNull();
});

it('locks, unpairs and ends sessions when the computer removes a Titan', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const { titan } = await registerTitan(access, phone);
  await loginWith(access, phone, titan);
  await access.lock(phone.deviceId);
  expect(access.unlocked(phone.deviceId)).toBe(false);
  await loginWith(access, phone, titan);
  expect(await access.removeTitan(titan.id)).toBe(true);
  expect(access.unlocked(phone.deviceId)).toBe(false);
  expect(await access.revokeDevice(phone.deviceId)).toBe(true);
  expect(access.deviceKey(phone.deviceId)).toBeNull();
  expect(access.status(phone.deviceId)).toBeNull();
});

it('redeems one code only once when two phones race for it', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const { code } = await access.createPairing('Testtelefon');
  const ids = await Promise.all([
    access.pair(code, new SoftPhone().publicKey),
    access.pair(code, new SoftPhone().publicKey),
  ]);
  expect(ids.filter(Boolean)).toHaveLength(1);
  expect(access.devices()).toHaveLength(1);
});

it('writes nothing for a wrong code and keeps only digests of codes', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  expect(await access.pair('a'.repeat(48), new SoftPhone().publicKey)).toBe(
    null,
  );
  await expect(
    readFile(path.join(dataDir, 'remote-access.json'), 'utf8'),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  const { code } = await access.createPairing('Testtelefon');
  expect(
    await readFile(path.join(dataDir, 'remote-access.json'), 'utf8'),
  ).not.toContain(code);
});

it('keeps pairing and Titans across a restart', async () => {
  const access = await RemoteAccess.open(dataDir, PARTY, now);
  const phone = await paired(access);
  const { titan } = await registerTitan(access, phone);
  const reopened = await RemoteAccess.open(dataDir, PARTY, now);
  expect(await loginWith(reopened, phone, titan)).not.toBeNull();
});

it('refuses unreadable state instead of replacing it', async () => {
  await writeFile(path.join(dataDir, 'remote-access.json'), '{broken');
  await expect(RemoteAccess.open(dataDir, PARTY, now)).rejects.toThrow(
    'existing data preserved',
  );
  expect(await readFile(path.join(dataDir, 'remote-access.json'), 'utf8')).toBe(
    '{broken',
  );
});
