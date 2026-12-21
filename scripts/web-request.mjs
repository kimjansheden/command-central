import { register } from 'node:module';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { loadCentralConfig, CentralRequestSchema } =
  await import('../src/config.ts');
const { requestCentralWeb } = await import('../src/webClient.ts');

try {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  if (!values.config) throw new Error('Configuration required');
  let input = '';
  for await (const chunk of process.stdin) {
    input += String(chunk);
    if (input.length > 100000) throw new Error('Request too large');
  }
  const config = await loadCentralConfig(values.config);
  const request = CentralRequestSchema.parse(JSON.parse(input));
  if (request.action === 'send' || request.action === 'create-chat') {
    if (!config.bridgeRoot) throw new Error('Bridge required');
    // Preserve the existing native sender guard before an optional client posts an operator send.
    const roles = await import(
      pathToFileURL(path.join(config.bridgeRoot, 'scripts/bridge_roles.mjs'))
        .href
    );
    roles.assertSenderRole('command-central.operator', 'Commander-in-Chief');
  }
  console.log(
    JSON.stringify(await requestCentralWeb(config, request, 'claude-panel')),
  );
} catch {
  console.log(
    JSON.stringify({
      error:
        'Starta Command Centrals webbserver och kontrollera klientens konfiguration och identitet.',
    }),
  );
  process.exitCode = 1;
}
