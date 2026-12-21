import { register } from 'node:module';
import { parseArgs } from 'node:util';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { loadCentralConfig, CentralRequestSchema } =
  await import('../src/config.ts');
const { dispatchCentral } = await import('../src/dispatch.ts');

// One JSON request on stdin, one allowlisted JSON response; no transcript or exception output.
try {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  if (!values.config) throw new Error('Missing config');
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk.toString();
    if (input.length > 100000) throw new Error('Request too large');
  }
  const config = await loadCentralConfig(values.config);
  const request = CentralRequestSchema.parse(JSON.parse(input));
  console.log(
    JSON.stringify(
      await dispatchCentral(config, request, {
        client: 'cli',
        trigger: 'command',
      }),
    ),
  );
} catch {
  console.log(
    JSON.stringify({
      error:
        'Command Central request failed. Check configuration, source access and request.lock before retrying.',
    }),
  );
  process.exitCode = 1;
}
