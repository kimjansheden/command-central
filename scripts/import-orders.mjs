import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

register(
  new URL('./lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { loadCentralConfig } = await import('../src/config.ts');
const { importOrders } = await import('../src/orderImport.ts');
const { orderInventory } = await import('../src/orderOwners.ts');

/**
 * Imports a delivery register into the configured order register, for agents
 * that keep a requirements file. Reimporting with the same --name updates
 * the same orders; nothing is sent to any chat.
 */
try {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      inventory: { type: 'string' },
      sources: { type: 'string' },
      name: { type: 'string' },
      title: { type: 'string' },
    },
  });
  if (!values.inventory || !values.name)
    throw new Error(
      'Usage: node scripts/import-orders.mjs --inventory <requirements.json> --name <register name> [--title <report heading>] [--sources <sources.json>] [--config <settings.json>]',
    );
  const client = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local/share'),
    'CommandCentral',
    'client.json',
  );
  const configFile =
    values.config ??
    process.env.COMMAND_CENTRAL_CONFIG ??
    JSON.parse(await readFile(client, 'utf8')).configFile;
  const config = await loadCentralConfig(configFile);
  const read = async (file) =>
    JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  const imported = importOrders(
    config,
    {
      namespace: values.name,
      title: values.title,
      inventory: await read(values.inventory),
      sources: values.sources ? await read(values.sources) : undefined,
    },
    (await orderInventory(config)).chats,
  );
  console.log(JSON.stringify({ imported, register: config.orderRegisterDir }));
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
