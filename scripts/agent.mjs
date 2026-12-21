import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { CentralRequestSchema, loadCentralConfig } =
  await import('../src/config.ts');
const { requestCentralWeb } = await import('../src/webClient.ts');

try {
  const { values } = parseArgs({
    options: { config: { type: 'string' }, search: { type: 'string' } },
  });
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
  process.stdin.setEncoding('utf8');
  let body = '';
  for await (const chunk of process.stdin) {
    body += chunk;
    if (Buffer.byteLength(body) > 100000) throw new Error('Request too large');
  }
  const request = CentralRequestSchema.parse(
    body.trim() ? JSON.parse(body) : { action: 'snapshot' },
  );
  if (
    request.action === 'send' ||
    (request.action === 'orders' &&
      ['remind', 'coordinate'].includes(request.command.kind))
  )
    throw new Error('Message sending requires the dashboard Send button');
  if (request.action === 'orders' && request.command.kind === 'location')
    throw new Error('The register location requires the dashboard settings');
  // A chat reports on and registers its own orders, and reads the register, without the operator
  // role. Its identity comes from the provider's environment, never from the request.
  const ownOrders =
    request.action === 'orders' &&
    ['report', 'register'].includes(request.command.kind);
  const readsOrders =
    request.action === 'orders' && request.command.kind === 'list';
  if (ownOrders) {
    const reporter =
      process.env.COMMAND_CHAIN_SESSION_ID ??
      process.env.CODEX_THREAD_ID ??
      process.env.CLAUDE_CODE_SESSION_ID;
    if (!reporter)
      throw new Error(
        'Order reports must run inside the Claude or Codex chat that does the work',
      );
    request.command.reporter = reporter;
  }
  if (
    request.action !== 'snapshot' &&
    request.action !== 'provider-models' &&
    !ownOrders &&
    !readsOrders
  ) {
    if (!config.bridgeRoot) throw new Error('Bridge identity guard required');
    const roles = await import(
      pathToFileURL(path.join(config.bridgeRoot, 'scripts/bridge_roles.mjs'))
        .href
    );
    roles.assertSenderRole('command-central.operator', 'Commander-in-Chief');
  }
  const result = await requestCentralWeb(config, request, 'agent');
  if (request.action === 'snapshot' && values.search) {
    const query = values.search.toLocaleLowerCase();
    result.chats = result.chats.filter((chat) =>
      `${chat.title} ${chat.project} ${chat.key}`
        .toLocaleLowerCase()
        .includes(query),
    );
  }
  console.log(JSON.stringify(result));
} catch (error) {
  console.log(
    JSON.stringify({
      error:
        'Command Central request failed. Check the server, configuration, selected ids and caller authority. Do not retry creation automatically.',
      detail: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
}
