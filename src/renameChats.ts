import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CentralConfig, CentralRequest } from './config';
import type { Chat } from '../types';
import { ChatTitleSchema } from './requestSchemas';
import type { RenameReceipt } from '../shared/rename';
import { renameNativeChat } from './nativeRename';
import { writeCentralJson } from './storage';

const SavedRename = z.object({
  requestId: z.uuid(),
  results: z.array(
    z.object({
      key: z.string(),
      before: z.string(),
      after: ChatTitleSchema,
      status: z.enum([
        'pending',
        'renamed',
        'unchanged',
        'conflict',
        'indeterminate',
      ]),
      detail: z.string().optional(),
    }),
  ),
});
type RenameRequest = Extract<CentralRequest, { action: 'rename-chats' }>;

/** A request id records exact old/new names before writes. Interrupted native calls remain uncertain and never auto-retry. */
async function previousRename(
  config: CentralConfig,
  request: RenameRequest,
): Promise<RenameReceipt | null> {
  try {
    const saved = SavedRename.parse(
      JSON.parse(
        await readFile(
          path.join(config.dataDir, `rename-${request.requestId}.json`),
          'utf8',
        ),
      ),
    );
    const changes = saved.results.map(({ key, before, after }) => ({
      key,
      before,
      after,
    }));
    if (JSON.stringify(changes) !== JSON.stringify(request.changes))
      throw new Error('Rename request id reused with different names');
    return {
      requestId: saved.requestId,
      results: saved.results.map((row) => ({
        ...row,
        status: row.status === 'pending' ? 'indeterminate' : row.status,
      })),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Applies a frozen preview to exact chat keys under the dispatcher lock; stale or missing names are reported per chat. */
export async function renameChats(
  config: CentralConfig,
  request: RenameRequest,
  chats: Chat[],
  rename = renameNativeChat,
): Promise<RenameReceipt> {
  const previous = await previousRename(config, request);
  if (previous) return previous;
  if (
    new Set(request.changes.map((row) => row.key)).size !==
    request.changes.length
  )
    throw new Error('Duplicate rename target');
  const receipt: z.infer<typeof SavedRename> = {
    requestId: request.requestId,
    results: request.changes.map((row) => ({ ...row, status: 'pending' })),
  };
  const save = () =>
    writeCentralJson(config, `rename-${request.requestId}.json`, receipt);
  await save();
  for (const row of receipt.results) {
    const chat = chats.find((chat) => chat.key === row.key);
    if (!chat || chat.title !== row.before) row.status = 'conflict';
    else if (row.before === row.after) row.status = 'unchanged';
    else {
      try {
        await rename(config, chat, row.after);
        row.status = 'renamed';
      } catch {
        row.status = 'indeterminate';
        row.detail =
          'Namnet kunde inte bekräftas. Uppdatera och kontrollera providern innan du försöker igen.';
      }
    }
    await save();
  }
  return receipt as RenameReceipt;
}
