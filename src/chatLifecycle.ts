import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Chat } from '../types';
import type { CentralConfig, CentralRequest } from './config';
import { manageNativeChat } from './nativeLifecycle';
import { writeCentralJson } from './storage';

const LifecyclePreferences = z.object({
  deleteRequested: z.array(z.string()).default([]),
});
const LifecycleReceipt = z.object({
  requestId: z.uuid(),
  operation: z.enum(['archive', 'unarchive', 'delete']),
  results: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      status: z.enum([
        'pending',
        'running',
        'completed',
        'conflict',
        'blocked',
        'awaiting-confirmation',
        'unsupported',
        'indeterminate',
      ]),
    }),
  ),
});
type LifecycleRequest = Extract<CentralRequest, { action: 'manage-chats' }>;

/** Reads the atomically saved receipt without the mutation lock so clients can observe an active batch. */
export async function readLifecycleProgress(
  config: CentralConfig,
  requestId: string,
) {
  const id = z.uuid().parse(requestId);
  try {
    return LifecycleReceipt.parse(
      JSON.parse(
        await readFile(
          path.join(config.dataDir, `lifecycle-${id}.json`),
          'utf8',
        ),
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Remember deletion intent so a launch receipt cannot recreate a deleted native chat in the dashboard. */
export async function readLifecyclePreferences(config: CentralConfig) {
  try {
    return LifecyclePreferences.parse(
      JSON.parse(
        await readFile(
          path.join(config.dataDir, 'chat-lifecycle.json'),
          'utf8',
        ),
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return LifecyclePreferences.parse({});
    throw error;
  }
}

/** Exact requests are idempotent; interrupted native requests remain uncertain instead of being retried. */
async function previousLifecycle(
  config: CentralConfig,
  request: LifecycleRequest,
) {
  try {
    const previous = await readLifecycleProgress(config, request.requestId);
    if (!previous) return null;
    if (
      previous.operation !== request.operation ||
      JSON.stringify(
        previous.results.map(({ key, title }) => ({ key, title })),
      ) !== JSON.stringify(request.targets)
    )
      throw new Error('Lifecycle request id reused');
    return {
      ...previous,
      results: previous.results.map((row) => ({
        ...row,
        status:
          row.status === 'pending' || row.status === 'running'
            ? ('indeterminate' as const)
            : row.status,
      })),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Saves intent before acting on a reviewed selection. Missing, renamed or working chats cannot be silently removed. */
export async function manageChats(
  config: CentralConfig,
  request: LifecycleRequest,
  chats: Chat[],
  manage = manageNativeChat,
) {
  if (request.operation === 'delete' && request.confirmDelete !== true)
    throw new Error('Deletion confirmation required');
  const previous = await previousLifecycle(config, request);
  if (previous) return previous;
  if (
    new Set(request.targets.map((row) => row.key)).size !==
    request.targets.length
  )
    throw new Error('Duplicate lifecycle target');
  const receipt: z.infer<typeof LifecycleReceipt> = {
    requestId: request.requestId,
    operation: request.operation,
    results: request.targets.map((row) => ({ ...row, status: 'pending' })),
  };
  const save = () =>
    writeCentralJson(config, `lifecycle-${request.requestId}.json`, receipt);
  await save();
  if (request.operation === 'delete') {
    const preferences = await readLifecyclePreferences(config);
    preferences.deleteRequested = [
      ...new Set([
        ...preferences.deleteRequested,
        ...request.targets.map((row) => row.key),
      ]),
    ];
    await writeCentralJson(config, 'chat-lifecycle.json', preferences);
  }
  for (const row of receipt.results) {
    const chat = chats.find((chat) => chat.key === row.key);
    if (!chat || chat.title !== row.title) row.status = 'conflict';
    else if (chat.status === 'working') row.status = 'blocked';
    else if (
      request.operation !== 'delete' &&
      chat.source !== 'gemini' &&
      Boolean(chat.archived) === (request.operation === 'archive')
    )
      row.status = 'completed';
    else {
      try {
        row.status = 'running';
        await save();
        row.status = await manage(config, chat, request.operation);
      } catch {
        row.status = 'indeterminate';
      }
    }
    await save();
  }
  return receipt;
}
