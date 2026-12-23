import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CentralConfig, CentralRequest } from './config';
import { centralConfigDigest } from './config';
import type { FamilyOrigin } from './familyHistory';

const ServerRecord = z.object({ url: z.url(), configDigest: z.string() });

/** Finds this configuration's running loopback server; a stale or foreign service is never used. */
export async function centralWebAddress(
  config: CentralConfig,
): Promise<string> {
  const record = ServerRecord.parse(
    JSON.parse(
      await readFile(path.join(config.dataDir, 'web-server.json'), 'utf8'),
    ),
  );
  const url = new URL(record.url);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid local server address');
  const digest = centralConfigDigest(config);
  if (record.configDigest !== digest)
    throw new Error('Different server configuration');
  const response = await fetch(`${url.origin}/api/health`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('Server unavailable');
  const health = z
    .object({
      service: z.literal('command-central'),
      configDigest: z.literal(digest),
    })
    .safeParse(await response.json());
  if (!health.success) throw new Error('Different local service');
  return url.origin;
}

/** Optional clients share the server's command contract, storage and delivery implementation. */
export async function requestCentralWeb(
  config: CentralConfig,
  request: CentralRequest,
  client: FamilyOrigin['client'] = 'unknown',
): Promise<unknown> {
  const origin = await centralWebAddress(config);
  const snapshot = request.action === 'snapshot';
  const response = await fetch(
    `${origin}${snapshot ? '/api/snapshot' : '/api/action'}`,
    {
      method: snapshot ? 'GET' : 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Command-Central-Client': client,
      },
      body: snapshot ? undefined : JSON.stringify(request),
      signal: AbortSignal.timeout(
        request.action === 'send' || request.action === 'create-chat'
          ? 600000
          : 120000,
      ),
    },
  );
  if (response.status === 422)
    // Refused before anything was done; the server says why.
    throw new Error(((await response.json()) as { error: string }).error);
  if (!response.ok) throw new Error('Command Central server request failed');
  return (await response.json()) as unknown;
}
