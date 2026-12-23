import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import QRCode from 'qrcode';
import { latestRelease } from './appRelease';
import { MAX_UPLOAD_BODY_BYTES, type StoredAttachment } from './attachments';
import { z } from 'zod';
import type { CentralRequest } from './config';
import type { FamilyOrigin } from './familyHistory';
import type { Snapshot } from '../types';
import {
  addressedTo,
  isJson,
  json,
  jsonFailure,
  MAX_ACTION_BYTES,
  parseAction,
  parseJson,
  readBody,
  readJson,
  securityHeaders,
  serveAsset,
} from './httpBasics';
import { PairingLabel, type RemoteAccess } from './remoteAccess';
import {
  deviceIdFor,
  parsePublicKey,
  type SignatureVerifier,
} from './requestSignature';

/**
 * The phone's entrance. It listens on its own loopback port that only the
 * relay reaches and answers for the configured public URL. Every API call
 * must be signed by a paired phone's key; reading and acting also need a
 * Titan login on that phone. Only the static build and a bare health probe
 * are public.
 */

/**
 * An unlocked phone can create chats through the normal provider launchers,
 * read, reply and organize. Desktop navigation and layout are local actions.
 */
export const REMOTE_ACTIONS: ReadonlySet<CentralRequest['action']> = new Set([
  'snapshot',
  'search',
  'conversation',
  'image',
  'provider-skills',
  'provider-models',
  'chat-settings',
  'create-chat',
  'send',
  'create-tag',
  'set-tag-color',
  'tag-chats',
  'set-family-selection',
  'save-group',
  'delete-group',
  'delete-groups',
  'pin-group',
  'sort-families',
  'reorder-families',
  'move-chats',
  'merge-groups',
  'rename-group',
  // Archiving is organizing; deletion is refused separately in the route.
  'manage-chats',
  'lifecycle-progress',
]);

/** Phone access as configured: its state, or why that state could not be read. */
export type RemoteAccessState =
  | { publicUrl: string; access: RemoteAccess }
  | { publicUrl: string; unavailable: string };

export type RemoteContext = {
  publicUrl: string;
  access: RemoteAccess;
  verifier: SignatureVerifier;
  files: ReadonlyMap<string, Buffer>;
  execute: (request: CentralRequest, origin?: FamilyOrigin) => Promise<unknown>;
  /** Stores one reply attachment; null when the upload is invalid. */
  upload: (value: unknown) => Promise<StoredAttachment | null>;
  /** The directory holding the app's signed release and its `latest.json`, when updates are offered. */
  appReleaseDir?: string;
};

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}

const FROM_PHONE: FamilyOrigin = { client: 'mobile', trigger: 'command' };

/**
 * An installed app is updated by hand, so its page can be older than this server. An older page sends a
 * project's name where the folder belongs, and the name is exchanged for that project's folder.
 */
async function withProjectFolder(
  value: unknown,
  context: RemoteContext,
): Promise<unknown> {
  const named = z.looseObject({ folder: z.string() }).safeParse(value).data;
  if (!named || path.isAbsolute(named.folder)) return value;
  const { projects } = (await context.execute(
    { action: 'snapshot' },
    FROM_PHONE,
  )) as Snapshot;
  const [project, another] = (projects ?? []).filter(
    ({ name }) => name === named.folder,
  );
  // Two projects of one name cannot be told apart, so neither is chosen.
  return project && !another ? { ...named, folder: project.folder } : value;
}

const MAX_PAIR_BYTES = 2000;
const PairBody = z.object({
  code: z.string().max(100),
  publicKey: z.string().max(400),
});
const RegisterBody = z.object({
  response: z.unknown(),
  label: PairingLabel.optional(),
});
const LoginBody = z.object({ response: z.unknown() });

/** Routes one request that arrived through the relay. */
export async function serveRemoteHttp(
  request: IncomingMessage,
  response: ServerResponse,
  context: RemoteContext,
): Promise<void> {
  securityHeaders(response);
  const origin = new URL(context.publicUrl).origin;
  if (!addressedTo(request, origin))
    return json(response, 403, { error: 'Origin refused' });
  try {
    const url = new URL(request.url ?? '/', origin);
    const method = request.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/api/health')
      return json(response, 200, { service: 'command-central', remote: true });
    if (!url.pathname.startsWith('/api/')) {
      if (method === 'GET')
        return serveAsset(url.pathname, response, context.files);
      return json(response, 404, { error: 'Not found' });
    }
    // The signed path is relative to the public URL, so the relay's prefix
    // does not matter: `/api/action` is signed as `api/action`.
    const signedPath = url.pathname.slice(1) + url.search;
    const signed = {
      device: header(request, 'x-cc-device'),
      time: header(request, 'x-cc-time'),
      nonce: header(request, 'x-cc-nonce'),
      signature: header(request, 'x-cc-signature'),
      arrivedAtMs: Date.now(),
    };
    const deviceId = signed.device ?? '';
    const pairing = method === 'POST' && url.pathname === '/api/pair';
    // Cheap refusals first: an unknown phone, a stale or reused nonce, or no
    // JSON, before any body is read or signature checked.
    const known = pairing ? null : context.access.deviceKey(deviceId);
    if (!pairing && !known) return json(response, 401, { error: 'Not paired' });
    if (!context.verifier.plausible(deviceId, signed))
      return json(response, 401, { error: 'Not signed' });
    if (method === 'POST' && !isJson(request))
      return json(response, 415, { error: 'JSON required' });
    const body = await readBody(
      request,
      pairing
        ? MAX_PAIR_BYTES
        : url.pathname === '/api/attachments'
          ? MAX_UPLOAD_BODY_BYTES
          : MAX_ACTION_BYTES,
    );
    if (body === null) return json(response, 413, { error: 'Too large' });
    const verify = (key: ReturnType<typeof parsePublicKey>) =>
      key !== null &&
      context.verifier.verify(key, deviceId, signed, method, signedPath, body);

    if (pairing) {
      // An open code is checked before the signature; proof of possession
      // then binds the code to the key being paired.
      const pair = PairBody.safeParse(parseJson(body));
      if (!pair.success || !context.access.pairingOpen(pair.data.code))
        return json(response, 401, {
          error: 'Koden är ogiltig eller har gått ut.',
        });
      const key = parsePublicKey(pair.data.publicKey);
      if (deviceIdFor(pair.data.publicKey) !== deviceId || !verify(key))
        return json(response, 401, { error: 'Not signed' });
      const paired = await context.access.pair(
        pair.data.code,
        pair.data.publicKey,
      );
      if (!paired)
        return json(response, 401, {
          error: 'Koden är ogiltig eller har gått ut.',
        });
      return json(response, 200, {
        deviceId: paired,
        ...context.access.status(paired),
      });
    }

    if (!verify(known)) return json(response, 401, { error: 'Not signed' });
    const value = method === 'POST' ? parseJson(body) : null;

    if (method === 'GET' && url.pathname === '/api/session')
      return json(response, 200, context.access.status(deviceId));
    if (method === 'POST' && url.pathname === '/api/titan/register/options') {
      const options = await context.access.registrationOptions(deviceId);
      return options
        ? json(response, 200, options)
        : json(response, 403, { error: 'Not allowed now' });
    }
    if (method === 'POST' && url.pathname === '/api/titan/register') {
      const parsed = RegisterBody.safeParse(value);
      const registered =
        parsed.success &&
        (await context.access.register(
          deviceId,
          parsed.data.response,
          parsed.data.label ?? 'Titan',
        ));
      return registered
        ? json(response, 200, context.access.status(deviceId))
        : json(response, 403, { error: 'Nyckeln kunde inte registreras.' });
    }
    if (method === 'POST' && url.pathname === '/api/titan/login/options') {
      const options = await context.access.loginOptions(deviceId);
      return options
        ? json(response, 200, options)
        : json(response, 403, { error: 'No security key registered' });
    }
    if (method === 'POST' && url.pathname === '/api/titan/login') {
      const parsed = LoginBody.safeParse(value);
      const until = parsed.success
        ? await context.access.login(deviceId, parsed.data.response)
        : null;
      return until
        ? json(response, 200, context.access.status(deviceId))
        : json(response, 401, { error: 'Inloggningen godkändes inte.' });
    }
    if (method === 'POST' && url.pathname === '/api/lock') {
      await context.access.lock(deviceId);
      return json(response, 200, context.access.status(deviceId));
    }

    if (!context.access.unlocked(deviceId))
      return json(response, 423, { error: 'Locked' });
    if (method === 'GET' && url.pathname === '/api/snapshot')
      return json(
        response,
        200,
        await context.execute({ action: 'snapshot' }, FROM_PHONE),
      );
    if (method === 'GET' && url.pathname === '/api/app/update') {
      const release = context.appReleaseDir
        ? await latestRelease(context.appReleaseDir)
        : null;
      return json(
        response,
        200,
        release
          ? {
              versionCode: release.versionCode,
              versionName: release.versionName,
              sha256: release.sha256,
              sizeBytes: release.sizeBytes,
            }
          : { versionCode: null },
      );
    }
    if (method === 'GET' && url.pathname === '/api/app/package') {
      const release = context.appReleaseDir
        ? await latestRelease(context.appReleaseDir)
        : null;
      if (!release) return json(response, 404, { error: 'No release' });
      response.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': release.sizeBytes,
      });
      await pipeline(createReadStream(release.path), response);
      return;
    }
    if (method === 'POST' && url.pathname === '/api/attachments') {
      const stored = await context.upload(value);
      return stored
        ? json(response, 200, stored)
        : json(response, 400, { error: 'Filen kunde inte tas emot.' });
    }
    if (method === 'POST' && url.pathname === '/api/action') {
      const action = parseAction(await withProjectFolder(value, context));
      if (!action) return json(response, 400, { error: 'Invalid request' });
      if (!REMOTE_ACTIONS.has(action.action))
        return json(response, 403, { error: 'Not available from a phone' });
      // Irreversible removal stays on the computer, where the provider asks for its own confirmation.
      if (action.action === 'manage-chats' && action.operation === 'delete')
        return json(response, 403, { error: 'Not available from a phone' });
      // Only signed content counts here, so unsigned headers set no metadata.
      return json(response, 200, await context.execute(action, FROM_PHONE));
    }
    json(response, 404, { error: 'Not found' });
  } catch (error) {
    // A download that breaks off has already sent its headers.
    if (response.headersSent) return void response.destroy();
    jsonFailure(response, error);
  }
}

const PairingRequest = z.object({ label: PairingLabel });
const IdRequest = z.object({ id: z.string().min(1).max(1024) });

/**
 * The computer's phone-access controls, served only on the local listener
 * after its origin check: list phones and Titans, issue a pairing code with
 * its QR code, approve a newly paired phone, unpair a phone, remove a Titan. Returns false when the path is
 * not one of these routes.
 */
export async function serveRemoteManagement(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  state: RemoteAccessState | undefined,
): Promise<boolean> {
  if (!pathname.startsWith('/api/remote')) return false;
  if (request.method === 'GET' && pathname === '/api/remote') {
    json(
      response,
      200,
      !state
        ? { enabled: false, devices: [], titans: [] }
        : 'access' in state
          ? {
              enabled: true,
              devices: state.access.devices(),
              titans: state.access.titans(),
            }
          : {
              enabled: true,
              devices: [],
              titans: [],
              unavailable: state.unavailable,
            },
    );
    return true;
  }
  const remote = state && 'access' in state ? state : undefined;
  if (!remote || request.method !== 'POST') {
    json(response, 404, { error: 'Not found' });
    return true;
  }
  if (!isJson(request)) {
    json(response, 415, { error: 'JSON required' });
    return true;
  }
  const body = await readJson(request, 2000);
  if (pathname === '/api/remote/pairing') {
    const parsed = PairingRequest.safeParse(body);
    if (!parsed.success) {
      json(response, 400, { error: 'Invalid request' });
      return true;
    }
    const { code, expiresAtMs } = await remote.access.createPairing(
      parsed.data.label,
    );
    // The app scans this QR code itself. A camera outside the app opens the
    // public page instead, which only says to use the app; the code sits in
    // the fragment, so it never reaches a server log.
    const link = `${remote.publicUrl}#pair=${code}`;
    json(response, 200, {
      code,
      link,
      expiresAtMs,
      qrSvg: await QRCode.toString(link, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 2,
      }),
    });
    return true;
  }
  const target = IdRequest.safeParse(body);
  if (!target.success) {
    json(response, 400, { error: 'Invalid request' });
    return true;
  }
  if (pathname === '/api/remote/approve') {
    json(response, 200, {
      approved: await remote.access.approve(target.data.id),
    });
    return true;
  }
  if (pathname === '/api/remote/revoke') {
    json(response, 200, {
      revoked: await remote.access.revokeDevice(target.data.id),
    });
    return true;
  }
  if (pathname === '/api/remote/remove-titan') {
    json(response, 200, {
      removed: await remote.access.removeTitan(target.data.id),
    });
    return true;
  }
  json(response, 404, { error: 'Not found' });
  return true;
}
