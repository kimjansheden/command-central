import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeWholeFile } from './wholeFile';
import { dispatchCentral } from './dispatch';
import type { CentralConfig, CentralRequest } from './config';
import { centralConfigDigest } from './config';
import { serveCentralHttp, type WebContext } from './webHttp';
import type { FamilyOrigin } from './familyHistory';
import { RemoteAccess } from './remoteAccess';
import { serveRemoteHttp, type RemoteAccessState } from './remoteHttp';
import { saveAttachment } from './attachments';
import { SignatureVerifier } from './requestSignature';
import { watchOrders } from './orderScanner';
import { OperatorOrders } from './operatorOrders';
import { publishOperatorVerifier } from './transport';

const INDEPENDENT_ACTIONS = new Set([
  'orders',
  'lifecycle-progress',
  'provider-console',
  'provider-models',
  'provider-skills',
  'chat-settings',
  'assigned-work-items',
  'ado-login',
  'search',
  'conversation',
  'image',
  'open',
]);

/** Freezes one built dashboard in memory so a concurrent rebuild cannot mix HTML with missing assets. */
async function builtFiles(assetsDir: string) {
  const html = await readFile(path.join(assetsDir, 'index.html'), 'utf8');
  const buildId = createHash('sha256').update(html).digest('hex');
  const files = new Map([
    [
      '/',
      Buffer.from(
        html.replace(
          '</head>',
          `<meta name="command-central-build" content="${buildId}"></head>`,
        ),
      ),
    ],
  ]);
  for (const entry of await readdir(path.join(assetsDir, 'assets'), {
    withFileTypes: true,
  })) {
    if (entry.isFile() && /\.(js|css|svg|png|ico)$/.test(entry.name))
      files.set(
        `/assets/${entry.name}`,
        await readFile(path.join(assetsDir, 'assets', entry.name)),
      );
  }
  return { files, buildId };
}

/**
 * Starts a loopback-only server and records its address for the optional Claude
 * client. With phone access enabled it also starts the phone's entrance.
 */
export async function startCentralWeb(
  config: CentralConfig,
  options: {
    port: number;
    /** Overrides the configured phone port, for tests. */
    remotePort?: number;
    assetsDir: string;
    /** Where the Android app's signed release and `latest.json` are, for phone updates. */
    appReleaseDir?: string;
    execute?: (
      request: CentralRequest,
      origin?: FamilyOrigin,
    ) => Promise<unknown>;
  },
) {
  let pending = Promise.resolve();
  /** A list read that waits for its turn. Whoever asks meanwhile shares it, so reads given up on do not pile up. */
  let waitingRead: Promise<unknown> | undefined;
  const execute =
    options.execute ??
    ((request: CentralRequest, origin?: FamilyOrigin) =>
      dispatchCentral(config, request, origin));
  const queued = (request: CentralRequest, origin?: FamilyOrigin) => {
    // Navigation and read-only lookups do not wait behind a source refresh or a send.
    if (INDEPENDENT_ACTIONS.has(request.action))
      return execute(request, origin);
    const reads = request.action === 'snapshot';
    if (reads && waitingRead) return waitingRead;
    const result = pending.then(() => {
      if (reads) waitingRead = undefined;
      return execute(request, origin);
    });
    if (reads) waitingRead = result;
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const { files, buildId } = await builtFiles(options.assetsDir);
  const remoteState = await openRemoteAccess(config);
  const remote =
    remoteState && 'access' in remoteState ? remoteState : undefined;
  const upload = (value: unknown) => saveAttachment(config.dataDir, value);
  const operatorOrders = new OperatorOrders();
  const context: WebContext = {
    operatorOrders,
    origin: '',
    files,
    buildId,
    configDigest: centralConfigDigest(config),
    dataDirectory: config.dataDir,
    orderRegisterDirectory: () => config.orderRegisterDir,
    execute: queued,
    upload,
    ...(remoteState ? { remote: remoteState } : {}),
  };
  const server = createServer((request, response) => {
    void serveCentralHttp(request, response, context);
  });
  await listen(server, options.port);
  server.once('close', watchOrders(config, !options.execute));
  // The phone's entrance shares the action queue and asset snapshot but has
  // its own loopback port, origin and signature check; only the relay reaches it.
  const verifier = new SignatureVerifier();
  const remoteServer =
    remote && config.remote?.enabled
      ? createServer((request, response) => {
          void serveRemoteHttp(request, response, {
            ...remote,
            verifier,
            files,
            execute: (action, origin) =>
              queued(
                action,
                action.action === 'send'
                  ? {
                      client: 'mobile',
                      trigger: 'command',
                      issueOperatorOrder: (target, message) =>
                        operatorOrders.issue(target, message, action.message),
                    }
                  : origin,
              ),
            upload,
            ...(options.appReleaseDir
              ? { appReleaseDir: options.appReleaseDir }
              : {}),
          });
        })
      : undefined;
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No local server address');
    context.origin = `http://127.0.0.1:${address.port}`;
    if (remoteServer && config.remote)
      await listen(remoteServer, options.remotePort ?? config.remote.port);
    await writeWholeFile(
      path.join(config.dataDir, 'web-server.json'),
      JSON.stringify({
        url: context.origin,
        configDigest: context.configDigest,
        pid: process.pid,
      }),
    );
    if (config.bridgeRoot) {
      await publishOperatorVerifier(config.bridgeRoot, context.origin).catch(
        () =>
          console.error(
            'Command Central bridge verifier discovery unavailable',
          ),
      );
    }
    return {
      server,
      url: context.origin,
      ...(remoteServer ? { remoteServer } : {}),
    };
  } catch (error) {
    for (const item of [server, remoteServer]) {
      if (!item?.listening) continue;
      item.closeAllConnections();
      await new Promise<void>((resolve) => item.close(() => resolve()));
    }
    throw error;
  }
}

/**
 * Reads the pairing state when phone access is enabled. An unreadable state
 * keeps the phone's entrance closed and says why on the computer, while the
 * computer's own dashboard still starts.
 */
async function openRemoteAccess(
  config: CentralConfig,
): Promise<RemoteAccessState | undefined> {
  if (!config.remote?.enabled) return undefined;
  const { publicUrl } = config.remote;
  const url = new URL(publicUrl);
  try {
    return {
      publicUrl,
      access: await RemoteAccess.open(config.dataDir, {
        rpId: url.hostname,
        origins: config.remote.webAuthnOrigins ?? [url.origin],
      }),
    };
  } catch {
    return {
      publicUrl,
      unavailable:
        'Telefonkopplingarna i remote-access.json kunde inte läsas. Telefonvägen är stängd tills filen är lagad eller borttagen och servern har startats om.',
    };
  }
}

/** Binds to loopback only; the relay is the sole way in from outside. */
function listen(server: Server, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
