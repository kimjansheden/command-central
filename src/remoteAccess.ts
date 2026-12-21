import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { KeyObject } from 'node:crypto';
import { z } from 'zod';
import { deviceIdFor, parsePublicKey } from './requestSignature';
import { writeCentralJson } from './storage';

/**
 * Phone access state: paired phones, registered Titan security keys and the
 * Titan sessions that unlock a phone.
 *
 * - Pairing: a one-use code from the computer registers the phone's public key.
 *   The phone signs every later request with the matching private key. A
 *   newly paired phone does nothing until it is approved on the computer, where
 *   its key fingerprint can be compared, so a leaked code alone is not enough.
 * - Titan: a hardware security key (WebAuthn, PIN required, device-bound only).
 *   A Titan login unlocks one approved phone for seven days. At most two
 *   Titans. The first is registered within ten minutes of approval; a second
 *   needs a Titan login from the last five minutes.
 * - Only digests of pairing codes are stored; public keys are not secrets.
 */

const FILE = 'remote-access.json';
export const PAIRING_TTL_MS = 10 * 60_000;
export const ENROLLMENT_WINDOW_MS = 10 * 60_000;
export const TITAN_SESSION_MS = 7 * 86_400_000;
export const FRESH_LOGIN_MS = 5 * 60_000;
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_TITANS = 2;
const MAX_PENDING = 100;
const CODE = /^[0-9a-f]{48}$/;

/** The short fingerprint shown on both the phone and the computer for approval. */
export function fingerprint(deviceId: string): string {
  const hex = Buffer.from(deviceId, 'base64url').toString('hex').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

const Label = z.string().trim().min(1).max(60);
export const PairingLabel = Label;
const StateSchema = z.object({
  userId: z.string().min(16).max(64),
  pairings: z.array(
    z.object({
      digest: z.string().regex(/^[0-9a-f]{64}$/),
      label: Label,
      expiresAtMs: z.number(),
    }),
  ),
  devices: z.array(
    z.object({
      id: z.string().min(1).max(64),
      publicKey: z.string().min(1).max(400),
      label: Label,
      pairedAtMs: z.number(),
      approvedAtMs: z.number().nullable().default(null),
      session: z
        .object({
          titanId: z.string().min(1).max(1024),
          startedAtMs: z.number(),
          expiresAtMs: z.number(),
        })
        .nullable(),
    }),
  ),
  titans: z.array(
    z.object({
      id: z.string().min(1).max(1024),
      publicKey: z.string().min(1).max(2048),
      counter: z.number().int().min(0),
      label: Label,
      createdAtMs: z.number(),
      lastUsedAtMs: z.number().nullable(),
    }),
  ),
});
type State = z.infer<typeof StateSchema>;
type Device = State['devices'][number];

export type RemoteDevice = {
  id: string;
  label: string;
  fingerprint: string;
  pairedAtMs: number;
  approved: boolean;
  unlockedUntilMs: number | null;
};
export type RemoteTitan = {
  id: string;
  label: string;
  createdAtMs: number;
  lastUsedAtMs: number | null;
};
export type PhoneStatus = {
  fingerprint: string;
  approved: boolean;
  titans: number;
  unlockedUntilMs: number | null;
  canRegisterTitan: boolean;
};

/** Where WebAuthn ceremonies are valid: the phone page's host and origin. */
export type RelyingParty = { rpId: string; origins: string[] };

type Purpose = 'register' | 'login';
type Ceremony = { deviceId: string; purpose: Purpose; expiresAtMs: number };

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sameDigest(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/** Accepts a WebAuthn JSON response's outer shape; the library checks the rest. */
const CredentialResponse = z.object({
  id: z.string().min(1).max(1024),
  rawId: z.string().min(1).max(1024),
  type: z.literal('public-key'),
  response: z.record(z.string(), z.unknown()),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

export class RemoteAccess {
  private writes: Promise<void> = Promise.resolve();
  private readonly ceremonies = new Map<string, Ceremony>();

  private constructor(
    private readonly dataDir: string,
    private state: State,
    private readonly party: RelyingParty,
    private readonly now: () => number,
  ) {}

  /** Missing state means nothing is paired; unreadable state fails without replacement. */
  static async open(
    dataDir: string,
    party: RelyingParty,
    now: () => number = Date.now,
  ): Promise<RemoteAccess> {
    try {
      const text = await readFile(path.join(dataDir, FILE), 'utf8');
      return new RemoteAccess(
        dataDir,
        StateSchema.parse(JSON.parse(text)),
        party,
        now,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('Cannot read phone access; existing data preserved');
      return new RemoteAccess(
        dataDir,
        {
          userId: randomBytes(16).toString('base64url'),
          pairings: [],
          devices: [],
          titans: [],
        },
        party,
        now,
      );
    }
  }

  // ---------------------------------------------------------------- pairing

  /** Issues a one-use pairing code valid for ten minutes; computer only. */
  async createPairing(
    label: string,
  ): Promise<{ code: string; expiresAtMs: number }> {
    const code = randomBytes(24).toString('hex');
    const expiresAtMs = this.now() + PAIRING_TTL_MS;
    await this.change((state) => {
      state.pairings.push({ digest: digest(code), label, expiresAtMs });
    });
    return { code, expiresAtMs };
  }

  /** True while `code` is an open pairing code; a cheap check before any signature work. */
  pairingOpen(code: string): boolean {
    return (
      CODE.test(code) &&
      this.openPairing(this.state, digest(code)) !== undefined
    );
  }

  /**
   * Redeems a pairing code once for a phone's public key. The caller has
   * already verified that the request is signed by that key. The phone then
   * waits for approval on the computer. Pairing the same key again starts over.
   */
  async pair(code: string, publicKey: string): Promise<string | null> {
    if (!this.pairingOpen(code) || !parsePublicKey(publicKey)) return null;
    const wanted = digest(code);
    const id = deviceIdFor(publicKey);
    return this.change((state) => {
      const pairing = this.openPairing(state, wanted);
      if (!pairing) return null;
      state.pairings = state.pairings.filter((item) => item !== pairing);
      state.devices = state.devices.filter((item) => item.id !== id);
      state.devices.push({
        id,
        publicKey,
        label: pairing.label,
        pairedAtMs: this.now(),
        approvedAtMs: null,
        session: null,
      });
      return id;
    });
  }

  /** Approves a paired phone on the computer; false when no such phone waits. */
  async approve(id: string): Promise<boolean> {
    return this.change((state) => {
      const device = this.findDevice(state, id);
      if (!device || device.approvedAtMs !== null) return false;
      device.approvedAtMs = this.now();
      return true;
    });
  }

  /** A paired phone's verification key, or null. */
  deviceKey(deviceId: string): KeyObject | null {
    const device = this.findDevice(this.state, deviceId);
    return device ? parsePublicKey(device.publicKey) : null;
  }

  /** What the phone may do next. */
  status(deviceId: string): PhoneStatus | null {
    const device = this.findDevice(this.state, deviceId);
    if (!device) return null;
    return {
      fingerprint: fingerprint(device.id),
      approved: device.approvedAtMs !== null,
      titans: this.state.titans.length,
      unlockedUntilMs: this.unlockedUntil(device),
      canRegisterTitan: this.mayRegister(this.state, device),
    };
  }

  /** True while a Titan login has unlocked this phone. */
  unlocked(deviceId: string): boolean {
    const device = this.findDevice(this.state, deviceId);
    return device ? this.unlockedUntil(device) !== null : false;
  }

  /** Ends this phone's Titan session; the pairing stays. */
  async lock(deviceId: string): Promise<void> {
    await this.change((state) => {
      const device = this.findDevice(state, deviceId);
      if (device) device.session = null;
    });
  }

  // ------------------------------------------------------------ Titan keys

  /** WebAuthn registration options, or null when this phone may not add a Titan now. */
  async registrationOptions(
    deviceId: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON | null> {
    const device = this.findDevice(this.state, deviceId);
    if (!device || !this.mayRegister(this.state, device)) return null;
    const options = await generateRegistrationOptions({
      rpName: 'Command Central',
      rpID: this.party.rpId,
      userName: 'command-central',
      userDisplayName: 'Command Central',
      userID: Buffer.from(this.state.userId, 'base64url'),
      timeout: CHALLENGE_TTL_MS,
      attestationType: 'none',
      excludeCredentials: this.state.titans.map((titan) => ({ id: titan.id })),
      authenticatorSelection: {
        authenticatorAttachment: 'cross-platform',
        residentKey: 'discouraged',
        userVerification: 'required',
      },
    });
    return this.remember(options, deviceId, 'register') ? options : null;
  }

  /** Verifies and stores a new Titan; device-bound keys with a verified PIN only. */
  async register(
    deviceId: string,
    response: unknown,
    label: string,
  ): Promise<boolean> {
    const parsed = CredentialResponse.safeParse(response);
    if (!parsed.success) return false;
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response: parsed.data as unknown as RegistrationResponseJSON,
        expectedChallenge: (challenge) =>
          this.consume(challenge, deviceId, 'register'),
        expectedOrigin: this.party.origins,
        expectedRPID: this.party.rpId,
        requireUserVerification: true,
      });
    } catch {
      return false;
    }
    if (!verified.verified) return false;
    const info = verified.registrationInfo;
    if (info.credentialDeviceType !== 'singleDevice' || info.credentialBackedUp)
      return false;
    return this.change((state) => {
      const device = this.findDevice(state, deviceId);
      if (!device || !this.mayRegister(state, device)) return false;
      if (state.titans.some((titan) => titan.id === info.credential.id))
        return false;
      state.titans.push({
        id: info.credential.id,
        publicKey: Buffer.from(info.credential.publicKey).toString('base64url'),
        counter: info.credential.counter,
        label,
        createdAtMs: this.now(),
        lastUsedAtMs: null,
      });
      return true;
    });
  }

  /** WebAuthn login options for a paired phone, or null when no Titan exists. */
  async loginOptions(
    deviceId: string,
  ): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
    if (!this.approvedDevice(this.state, deviceId) || !this.state.titans.length)
      return null;
    const options = await generateAuthenticationOptions({
      rpID: this.party.rpId,
      timeout: CHALLENGE_TTL_MS,
      userVerification: 'required',
      allowCredentials: this.state.titans.map((titan) => ({ id: titan.id })),
    });
    return this.remember(options, deviceId, 'login') ? options : null;
  }

  /** Verifies a Titan login and unlocks the phone for seven days; returns the end time. */
  async login(deviceId: string, response: unknown): Promise<number | null> {
    const parsed = CredentialResponse.safeParse(response);
    if (!parsed.success) return null;
    const titan = this.state.titans.find((item) => item.id === parsed.data.id);
    if (!titan || !this.approvedDevice(this.state, deviceId)) return null;
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response: parsed.data as unknown as AuthenticationResponseJSON,
        expectedChallenge: (challenge) =>
          this.consume(challenge, deviceId, 'login'),
        expectedOrigin: this.party.origins,
        expectedRPID: this.party.rpId,
        credential: {
          id: titan.id,
          publicKey: Buffer.from(titan.publicKey, 'base64url'),
          counter: titan.counter,
        },
        requireUserVerification: true,
      });
    } catch {
      return null;
    }
    const info = verified.authenticationInfo;
    if (
      !verified.verified ||
      info.credentialDeviceType !== 'singleDevice' ||
      info.credentialBackedUp
    )
      return null;
    const seenCounter = titan.counter;
    return this.change((state) => {
      const current = state.titans.find((item) => item.id === titan.id);
      const device = this.approvedDevice(state, deviceId);
      // The key was removed, or used by another login meanwhile.
      if (!current || !device || current.counter !== seenCounter) return null;
      const now = this.now();
      current.counter = info.newCounter;
      current.lastUsedAtMs = now;
      device.session = {
        titanId: current.id,
        startedAtMs: now,
        expiresAtMs: now + TITAN_SESSION_MS,
      };
      return device.session.expiresAtMs;
    });
  }

  // ------------------------------------------------------- computer controls

  devices(): RemoteDevice[] {
    return this.state.devices
      .map((device) => ({
        id: device.id,
        label: device.label,
        fingerprint: fingerprint(device.id),
        pairedAtMs: device.pairedAtMs,
        approved: device.approvedAtMs !== null,
        unlockedUntilMs: this.unlockedUntil(device),
      }))
      .sort((a, b) => b.pairedAtMs - a.pairedAtMs);
  }

  titans(): RemoteTitan[] {
    return this.state.titans.map(
      ({ id, label, createdAtMs, lastUsedAtMs }) => ({
        id,
        label,
        createdAtMs,
        lastUsedAtMs,
      }),
    );
  }

  /** Unpairs a phone at once; false when no such phone exists. */
  async revokeDevice(id: string): Promise<boolean> {
    return this.change((state) => {
      const before = state.devices.length;
      state.devices = state.devices.filter((item) => item.id !== id);
      return state.devices.length < before;
    });
  }

  /** Removes a Titan and ends every session it unlocked. */
  async removeTitan(id: string): Promise<boolean> {
    return this.change((state) => {
      const before = state.titans.length;
      state.titans = state.titans.filter((item) => item.id !== id);
      for (const device of state.devices)
        if (device.session?.titanId === id) device.session = null;
      return state.titans.length < before;
    });
  }

  // ---------------------------------------------------------------- helpers

  private findDevice(state: State, id: string): Device | undefined {
    return state.devices.find((item) => item.id === id);
  }

  /** A phone the computer has approved; nothing else may use Titan ceremonies. */
  private approvedDevice(state: State, id: string): Device | undefined {
    const device = this.findDevice(state, id);
    return device?.approvedAtMs !== null ? device : undefined;
  }

  private unlockedUntil(device: Device): number | null {
    const session = device.session;
    return device.approvedAtMs !== null &&
      session &&
      session.expiresAtMs > this.now() &&
      this.state.titans.some((titan) => titan.id === session.titanId)
      ? session.expiresAtMs
      : null;
  }

  /** First Titan: within ten minutes of approval. Second: after a fresh Titan login. */
  private mayRegister(state: State, device: Device): boolean {
    const now = this.now();
    if (device.approvedAtMs === null || state.titans.length >= MAX_TITANS)
      return false;
    if (!state.titans.length)
      return now - device.approvedAtMs <= ENROLLMENT_WINDOW_MS;
    return (
      device.session !== null &&
      device.session.expiresAtMs > now &&
      now - device.session.startedAtMs <= FRESH_LOGIN_MS
    );
  }

  private openPairing(
    state: State,
    wanted: string,
  ): State['pairings'][number] | undefined {
    const now = this.now();
    return state.pairings.find(
      (item) => item.expiresAtMs > now && sameDigest(item.digest, wanted),
    );
  }

  /**
   * Remembers a ceremony's challenge for one device and purpose. A device has
   * at most one open ceremony per purpose, so no phone can crowd out another.
   */
  private remember(
    options: { challenge: string },
    deviceId: string,
    purpose: Purpose,
  ): boolean {
    const now = this.now();
    for (const [challenge, ceremony] of this.ceremonies)
      if (
        ceremony.expiresAtMs <= now ||
        (ceremony.deviceId === deviceId && ceremony.purpose === purpose)
      )
        this.ceremonies.delete(challenge);
    if (this.ceremonies.size >= MAX_PENDING) return false;
    this.ceremonies.set(options.challenge, {
      deviceId,
      purpose,
      expiresAtMs: now + CHALLENGE_TTL_MS,
    });
    return true;
  }

  /**
   * Spends the device's own challenge once, even when the answer then fails
   * verification. Another device cannot spend it.
   */
  private consume(challenge: string, deviceId: string, purpose: Purpose) {
    const ceremony = this.ceremonies.get(challenge);
    if (ceremony?.deviceId !== deviceId || ceremony.purpose !== purpose)
      return false;
    this.ceremonies.delete(challenge);
    return ceremony.expiresAtMs > this.now();
  }

  /**
   * Applies one change to a copy with expired pairing codes pruned, then
   * persists it. Memory is updated only after the write succeeds, and writes
   * are serialized.
   */
  private change<T>(mutate: (state: State) => T): Promise<T> {
    const result = this.writes.then(async () => {
      const now = this.now();
      const next: State = structuredClone({
        ...this.state,
        pairings: this.state.pairings.filter((item) => item.expiresAtMs > now),
      });
      const value = mutate(next);
      await writeCentralJson({ dataDir: this.dataDir }, FILE, next);
      this.state = next;
      return value;
    });
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
