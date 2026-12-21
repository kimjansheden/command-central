import { register } from 'node:module';
import { execFile, spawn } from 'node:child_process';
import { closeSync, openSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { z } from 'zod';

register(
  new URL('./lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { loadCentralConfig, centralConfigDigest } =
  await import('../src/config.ts');
const { withCentralLock } = await import('../src/storage.ts');
const exec = promisify(execFile);

/** Checks native executable and argv identity independently of the PID/port observation. */
function verifyCommand(owner, configFile) {
  const argument = /--config(?:=|\s+)(?:"([^"]+)"|(\S+))/.exec(owner.command);
  if (!argument) throw new Error('Server configuration argument missing');
  const configured = argument[1] ?? argument[2];
  const scriptArgument =
    /(?:^|\s)(?:"([^"]*web\.mjs)"|(\S*web\.mjs))(?=\s|$)/.exec(owner.command);
  if (!scriptArgument) throw new Error('Server entry point missing');
  const script = scriptArgument[1] ?? scriptArgument[2];
  // The entry point supports absolute paths and launchers using the tool directory as cwd.
  const knownScripts = [
    fileURLToPath(new URL('./web.mjs', import.meta.url)),
    'scripts/web.mjs',
    'scripts\\web.mjs',
  ];
  if (
    !knownScripts.includes(script) ||
    realpathSync.native(owner.exe).toLowerCase() !==
      realpathSync.native(process.execPath).toLowerCase() ||
    !path.isAbsolute(configured) ||
    realpathSync.native(configured).toLowerCase() !==
      realpathSync.native(configFile).toLowerCase()
  )
    throw new Error('Server ownership could not be established');
}

/** Verifies both the listening PID and its executable/configuration before replacing an existing Windows server. */
async function verifyOwner(record, configFile) {
  z.object({
    pid: z.number().int().positive(),
    url: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/),
  }).parse(record);
  if (record.pid === process.pid) throw new Error('Invalid server PID');
  const url = new URL(record.url);
  if (process.platform !== 'win32')
    throw new Error('Automatic PID ownership verification requires Windows');
  const command = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${record.pid}'; $owners = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ${Number(url.port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess); [pscustomobject]@{exe=$p.ExecutablePath; command=$p.CommandLine; owners=$owners} | ConvertTo-Json -Compress`;
  const { stdout } = await exec(
    'powershell.exe',
    ['-NoProfile', '-Command', command],
    // The process and port queries can take well over ten seconds on a loaded machine.
    { windowsHide: true, timeout: 60000 },
  );
  const owner = JSON.parse(stdout);
  if (!owner.exe && !owner.command && owner.owners.length === 0)
    return { url, alive: false };
  if (!owner.owners.includes(record.pid))
    throw new Error('Server is not the port owner');
  verifyCommand(owner, configFile);
  const response = await fetch(`${url.origin}/api/health`, {
    signal: AbortSignal.timeout(3000),
  });
  const health = await response.json();
  if (
    !response.ok ||
    health.service !== 'command-central' ||
    health.configDigest !== record.configDigest
  )
    throw new Error('Server health identity mismatch');
  return { url, alive: true };
}

/**
 * How long the old server may take to exit and the replacement to answer its
 * health check. A replacement that misses its deadline is stopped, which
 * leaves no server running, so both allow for a machine whose CPU is fully
 * used by other work: Node startup and the TypeScript loader then take tens
 * of seconds instead of one.
 */
const EXIT_WAIT_MS = 60_000;
const HEALTH_WAIT_MS = 180_000;

/** Waits for the verified process to exit before another server binds its port. */
async function waitForExit(pid) {
  for (const deadline = Date.now() + EXIT_WAIT_MS; Date.now() < deadline;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Previous server did not exit');
}

/** Waits for this exact replacement's descriptor and health response; source data is never requested during maintenance. */
async function waitForServer(config, child, url) {
  for (const deadline = Date.now() + HEALTH_WAIT_MS; Date.now() < deadline;) {
    if (child.exitCode !== null) throw new Error('Replacement server exited');
    try {
      const record = JSON.parse(
        await readFile(path.join(config.dataDir, 'web-server.json'), 'utf8'),
      );
      const response = await fetch(`${url.origin}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      const health = await response.json();
      if (
        record.pid === child.pid &&
        response.ok &&
        health.service === 'command-central' &&
        health.configDigest === centralConfigDigest(config)
      )
        return;
    } catch {
      /* The verified server may still be binding its listening port. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Replacement server did not become healthy');
}

/** Holds the normal mutation lock while replacing only a verified server, leaving family/tag/receipt files untouched. */
async function restart(config, configFile) {
  return withCentralLock(config, async () => {
    let record;
    try {
      record = JSON.parse(
        await readFile(path.join(config.dataDir, 'web-server.json'), 'utf8'),
      );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    let url = new URL('http://127.0.0.1:43123');
    if (record) {
      // The owner checks bind the record to this configuration file; its content may have changed.
      const owner = await verifyOwner(record, configFile);
      url = owner.url;
      if (owner.alive) {
        process.kill(record.pid);
        await waitForExit(record.pid);
      }
    }
    const log = openSync(path.join(config.dataDir, 'server-startup.log'), 'a');
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('./web.mjs', import.meta.url)),
        '--config',
        configFile,
        '--port',
        url.port,
      ],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        windowsHide: true,
        detached: true,
        stdio: ['ignore', log, log],
      },
    );
    closeSync(log);
    child.unref();
    let spawnError;
    child.on('error', (error) => {
      spawnError = error;
    });
    try {
      await waitForServer(config, child, url);
      if (spawnError) throw spawnError;
    } catch (error) {
      child.kill();
      throw error;
    }
    return { service: 'command-central', pid: child.pid, url: url.origin };
  });
}

try {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  if (!values.config || !path.isAbsolute(values.config))
    throw new Error('Absolute configuration required');
  console.log(
    JSON.stringify(
      await restart(await loadCentralConfig(values.config), values.config),
    ),
  );
} catch (error) {
  console.error(
    `Command Central-servern kunde inte uppdateras. Kontrollera serveridentitet, request.lock och server-startup.log. En pågående ändring eller sändning måste få avslutas före uppdateringen. Orsak: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
