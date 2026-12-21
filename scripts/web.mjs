import { register } from 'node:module';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

register(
  new URL('../scripts/lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { loadCentralConfig } = await import('../src/config.ts');
const { startCentralWeb } = await import('../src/webServer.ts');

try {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      port: { type: 'string', default: '43123' },
    },
  });
  if (!values.config) throw new Error('Configuration required');
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid port');
  const config = await loadCentralConfig(values.config);
  const running = await startCentralWeb(config, {
    port,
    assetsDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    appReleaseDir: fileURLToPath(new URL('../mobile/release', import.meta.url)),
  });
  console.log(
    JSON.stringify({
      service: 'command-central',
      url: running.url,
      pid: process.pid,
    }),
  );
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      running.remoteServer?.closeAllConnections();
      running.remoteServer?.close();
      running.server.closeAllConnections();
      running.server.close(() => process.exit(0));
    });
} catch {
  console.error(
    'Command Central could not start. The selected data directory must already exist. Check --config, --port, installed Node dependencies and the web build.',
  );
  process.exitCode = 1;
}
