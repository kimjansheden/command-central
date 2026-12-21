import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CentralRequest } from './config';
import type { OperatorOrders } from './operatorOrders';
import { parseFamilyOrigin, type FamilyOrigin } from './familyHistory';
import {
  isJson,
  json,
  originAllowed,
  readAction,
  readJson,
  securityHeaders,
  serveAsset,
} from './httpBasics';
import { serveRemoteManagement, type RemoteAccessState } from './remoteHttp';
import { MAX_UPLOAD_BODY_BYTES, type StoredAttachment } from './attachments';
import { withThreadUsage } from './threadUsage';

export type WebContext = {
  operatorOrders: OperatorOrders;
  origin: string;
  configDigest: string;
  dataDirectory: string;
  /** Read per request: the register location is a live setting. */
  orderRegisterDirectory: () => string;
  buildId: string;
  files: ReadonlyMap<string, Buffer>;
  execute: (request: CentralRequest, origin?: FamilyOrigin) => Promise<unknown>;
  /** Stores one reply attachment; null when the upload is invalid. */
  upload: (value: unknown) => Promise<StoredAttachment | null>;
  /** Phone access, when configured; its pairing controls are served here. */
  remote?: RemoteAccessState;
};

/** Routes the browser and optional plugin client through the same backend action contract. */
export async function serveCentralHttp(
  request: IncomingMessage,
  response: ServerResponse,
  context: WebContext,
): Promise<void> {
  securityHeaders(response);
  try {
    // Refuses rather than throws while the listener's address is not yet known.
    if (!context.origin || !originAllowed(request, context.origin))
      return json(response, 403, { error: 'Origin refused' });
    const url = new URL(request.url ?? '/', context.origin);
    if (
      request.method === 'POST' &&
      url.pathname === '/api/operator-order/claim'
    ) {
      if (!isJson(request))
        return json(response, 415, { error: 'JSON required' });
      const order = context.operatorOrders.claim(await readJson(request, 1024));
      return json(
        response,
        order ? 200 : 404,
        order ?? { error: 'No matching order' },
      );
    }
    if (request.method === 'GET' && url.pathname === '/api/health')
      return json(response, 200, {
        service: 'command-central',
        configDigest: context.configDigest,
        dataDirectory: context.dataDirectory,
        orderRegisterDirectory: context.orderRegisterDirectory(),
        buildId: context.buildId,
      });
    if (request.method === 'GET' && url.pathname === '/api/snapshot')
      return json(
        response,
        200,
        await withThreadUsage(await context.execute({ action: 'snapshot' })),
      );
    if (
      await serveRemoteManagement(
        request,
        response,
        url.pathname,
        context.remote,
      )
    )
      return;
    if (request.method === 'POST' && url.pathname === '/api/action') {
      if (!isJson(request))
        return json(response, 415, { error: 'JSON required' });
      const action = await readAction(request);
      if (!action) return json(response, 400, { error: 'Invalid request' });
      const origin = parseFamilyOrigin(
        request.headers['x-command-central-client'],
        request.headers['x-command-central-trigger'],
      );
      return json(
        response,
        200,
        await context.execute(
          action,
          action.action === 'send' && origin.client === 'dashboard'
            ? {
                ...origin,
                issueOperatorOrder: (target, message) =>
                  context.operatorOrders.issue(
                    target,
                    message,
                    action.message,
                    'dashboard',
                  ),
              }
            : origin,
        ),
      );
    }
    if (request.method === 'POST' && url.pathname === '/api/attachments') {
      if (!isJson(request))
        return json(response, 415, { error: 'JSON required' });
      const stored = await context.upload(
        await readJson(request, MAX_UPLOAD_BODY_BYTES),
      );
      return stored
        ? json(response, 200, stored)
        : json(response, 400, { error: 'Filen kunde inte tas emot.' });
    }
    if (request.method === 'GET')
      return serveAsset(url.pathname, response, context.files);
    json(response, 404, { error: 'Not found' });
  } catch {
    json(response, 503, {
      error: 'Begäran misslyckades. Tidigare data och kvitton har bevarats.',
    });
  }
}
