import { stat } from 'node:fs/promises';
import path from 'node:path';

/** Require the machine's explicit storage selection before contacting or starting a server. */
export async function verifyDataDirectory(client, config) {
  if (
    typeof client.dataDir !== 'string' ||
    !path.isAbsolute(client.dataDir) ||
    typeof config.dataDir !== 'string' ||
    !path.isAbsolute(config.dataDir) ||
    path.relative(client.dataDir, config.dataDir) !== ''
  )
    throw new Error(
      'Välj dataplats för den här datorn: kör installationen med -DataDirectory som matchar dataDir i serverkonfigurationen.',
    );
  const directory = await stat(client.dataDir).catch((error) => {
    if (error.code === 'ENOENT')
      throw new Error(
        `Vald dataplats saknas: ${client.dataDir}. Återställ den innan appen startas.`,
      );
    throw error;
  });
  if (!directory.isDirectory())
    throw new Error('Den valda dataplatsen är ingen katalog.');
}
