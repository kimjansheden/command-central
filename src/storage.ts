import { open, readFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { writeWholeFile } from './wholeFile';
import { z } from 'zod';
import { GroupSchema, type CentralConfig, type CentralGroup } from './config';

/** Missing groups mean an empty personal collection; malformed storage fails without replacement. */
export async function readCentralGroups(
  config: CentralConfig,
): Promise<CentralGroup[]> {
  try {
    const groups = z
      .array(GroupSchema)
      .parse(
        JSON.parse(
          await readFile(path.join(config.dataDir, 'groups.json'), 'utf8'),
        ),
      );
    if (new Set(groups.map((group) => group.id)).size !== groups.length)
      throw new Error('Duplicate groups');
    return groups;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Cannot read saved groups; existing data preserved');
  }
}

/** Atomic writes are serialized by the process lock held by the request dispatcher. */
export async function writeCentralJson(
  config: Pick<CentralConfig, 'dataDir'>,
  name: string,
  value: unknown,
): Promise<void> {
  await writeWholeFile(
    path.join(config.dataDir, name),
    `${JSON.stringify(value)}\n`,
  );
}

/** Serializes one-shot clients, including source reads; stale locks require operator inspection. */
export async function withCentralLock<T>(
  config: CentralConfig,
  operation: () => Promise<T>,
): Promise<T> {
  const lockPath = path.join(config.dataDir, 'request.lock');
  const handle = await open(lockPath, 'wx');
  try {
    await handle.writeFile(
      JSON.stringify({ pid: process.pid, startedAtMs: Date.now() }),
    );
    return await operation();
  } finally {
    await handle.close();
    await unlink(lockPath);
  }
}

export const ReceiptSchema = z.object({
  requestId: z.uuid(),
  createdAtMs: z.number().optional(),
  results: z.array(
    z.object({
      key: z.string(),
      status: z.enum([
        'sending',
        'delivered',
        'pending',
        'accepted',
        'undeliverable',
        'indeterminate',
        'blocked',
      ]),
      id: z.string().optional(),
      /** Why nothing was sent, in the operator's words. */
      reason: z.string().max(300).optional(),
      /** What did not go as chosen for a message that was sent, in the operator's words. */
      note: z.string().max(300).optional(),
    }),
  ),
});
export type CentralReceipt = z.infer<typeof ReceiptSchema>;

/** Returns recent content-free receipts, with interrupted sends kept as uncertain outcomes. */
export async function readCentralReceipts(
  config: CentralConfig,
): Promise<CentralReceipt[]> {
  const files = (await readdir(config.dataDir)).filter((file) =>
    /^receipt-[0-9a-f-]{36}\.json$/.test(file),
  );
  const receipts = await Promise.all(
    files.map(async (file) => {
      const receipt = ReceiptSchema.parse(
        JSON.parse(await readFile(path.join(config.dataDir, file), 'utf8')),
      );
      return {
        ...receipt,
        // A native message ID distinguishes an accepted reply from an interrupted send.
        results: receipt.results.map((item) =>
          item.status === 'sending' && !item.id
            ? { ...item, status: 'indeterminate' as const }
            : item,
        ),
      };
    }),
  );
  return receipts
    .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0))
    .slice(-50);
}
