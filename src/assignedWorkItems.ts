import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { CentralConfig, CentralRequest } from './config';
import { AdoConnectionSchema, type AdoConnection } from './requestSchemas';
import { readJsonProcess } from './jsonProcess';
import { writeCentralJson } from './storage';

const WorkItems = z.object({
  status: z.enum(['ready', 'auth-required', 'error']),
  items: z.array(
    z.object({
      id: z.number().int().positive(),
      title: z.string(),
      state: z.string(),
      type: z.string(),
      project: z.string(),
    }),
  ),
});

/** Reads one explicitly configured credential target. Child stdin carries credentials; stdout contains only work-item metadata. */
async function queryAssigned(
  connection: AdoConnection,
  credentials?: { username: string; password: string },
) {
  if (process.platform !== 'win32')
    throw new Error('Windows authentication required');
  return WorkItems.parse(
    await readJsonProcess(
      [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        fileURLToPath(
          new URL('../scripts/assigned-work-items.ps1', import.meta.url),
        ),
      ],
      JSON.stringify({ connection, ...credentials }),
      (value) => value,
      true,
    ),
  );
}

/** A machine-configured endpoint takes precedence; connection files contain no credentials. */
async function requestConnection(
  config: CentralConfig,
  request: Extract<
    CentralRequest,
    { action: 'assigned-work-items' | 'ado-login' }
  >,
): Promise<AdoConnection | undefined> {
  let connection = config.ado;
  if (request.action === 'ado-login') {
    if (
      connection &&
      connection.collectionUrl.replace(/\/$/u, '') !==
        request.connection.collectionUrl.replace(/\/$/u, '')
    )
      throw new Error('Configured ADO endpoint differs');
    connection = {
      ...request.connection,
      ...(connection?.credentialTarget
        ? { credentialTarget: connection.credentialTarget }
        : {}),
    };
  }
  if (!connection) {
    try {
      connection = AdoConnectionSchema.parse(
        JSON.parse(
          await readFile(
            path.join(config.dataDir, 'ado-connection.json'),
            'utf8',
          ),
        ),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return connection;
}

/** Stores only the endpoint and project in collection data; passwords are stored by the Windows credential adapter after authentication. */
export async function assignedWorkItems(
  config: CentralConfig,
  request: Extract<
    CentralRequest,
    { action: 'assigned-work-items' | 'ado-login' }
  >,
  query = queryAssigned,
) {
  const connection = await requestConnection(config, request);
  if (!connection)
    return { status: 'configuration-required' as const, items: [] };
  try {
    const result = await query(
      connection,
      request.action === 'ado-login'
        ? { username: request.username, password: request.password }
        : undefined,
    );
    if (result.status === 'ready' && request.action === 'ado-login')
      await writeCentralJson(config, 'ado-connection.json', connection);
    return {
      ...result,
      connection: {
        collectionUrl: connection.collectionUrl,
        project: connection.project,
      },
    };
  } catch {
    return {
      status: 'error' as const,
      items: [],
      connection: {
        collectionUrl: connection.collectionUrl,
        project: connection.project,
      },
    };
  }
}
