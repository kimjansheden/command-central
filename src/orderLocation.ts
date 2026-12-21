import { existsSync } from 'node:fs';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import {
  centralConfigFile,
  requireOrderRegisterDir,
  type CentralConfig,
} from './config';
import { withOrders } from './orderStore';
import { orderScanRunning } from './orderScanner';
import { orderRemindersActive } from './orderReminders';
import type { OrderLocation } from '../shared/orders';

const REGISTER_FILE = 'orders.sqlite';
const HANDOFFS = 'order-handoffs';

/** A folder that already holds a register keeps it; an empty folder receives a consistent copy of the current one. */
function carryRegister(from: string, to: string): boolean {
  if (existsSync(path.join(to, REGISTER_FILE))) return false;
  const target = path.join(to, REGISTER_FILE);
  withOrders({ orderRegisterDir: from }, (db) =>
    db.prepare('VACUUM INTO ?').run(target),
  );
  return true;
}

/** Writes only `orderRegisterDir`, preserving every other setting in the private configuration file. */
async function persistLocation(file: string, directory: string): Promise<void> {
  const settings = JSON.parse(
    (await readFile(file, 'utf8')).replace(/^\uFEFF/, ''),
  ) as Record<string, unknown>;
  settings['orderRegisterDir'] = directory;
  await writeFileAtomic(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/**
 * Moves the live register to another existing folder. The folder must exist;
 * nothing is created in its place. The previous register stays where it was.
 */
export async function chooseOrderRegister(
  config: CentralConfig,
  requested: string,
): Promise<OrderLocation> {
  if (!path.isAbsolute(requested))
    throw new Error('Ange en fullständig sökväg till en befintlig mapp.');
  const directory = path.resolve(requested);
  await requireOrderRegisterDir(directory);
  const file = centralConfigFile(config);
  if (!file)
    throw new Error(
      'Inställningsfilen är okänd för den här servern. Starta om Command Central.',
    );
  if (path.relative(config.orderRegisterDir, directory) === '')
    return { directory, copied: false };
  if (orderScanRunning(config) || orderRemindersActive(config))
    throw new Error(
      'Registret används just nu av en skanning eller påminnelse. Försök igen när den är klar.',
    );
  const previous = config.orderRegisterDir;
  const copied = carryRegister(previous, directory);
  if (copied && existsSync(path.join(previous, HANDOFFS)))
    await cp(path.join(previous, HANDOFFS), path.join(directory, HANDOFFS), {
      recursive: true,
      errorOnExist: false,
      force: false,
    });
  await persistLocation(file, directory);
  config.orderRegisterDir = directory;
  return { directory, copied };
}
