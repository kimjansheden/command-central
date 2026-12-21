import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { homedir } from 'node:os';
import type { CentralConfig } from './config';

const exec = promisify(execFile);
const historyHomes = new Map<string, Promise<string[]>>();

/** Discovers the native home and the configured WSL distribution's home without changing provider settings. */
export async function geminiHistoryHomes(
  config: CentralConfig,
): Promise<string[]> {
  if (config.geminiHomes) return config.geminiHomes;
  if (!config.geminiCommand) return [];
  const provider = config.geminiCommand ?? [];
  const key = JSON.stringify(provider);
  let pending = historyHomes.get(key);
  if (!pending) {
    pending = (async () => {
      const homes = [path.join(homedir(), '.gemini')];
      if (
        provider[0] &&
        path.basename(provider[0]).toLowerCase() === 'wsl.exe'
      ) {
        const index = provider.indexOf('--exec');
        if (index < 1) throw new Error('The WSL Gemini command needs --exec');
        const { stdout } = await exec(
          provider[0],
          [
            ...provider.slice(1, index),
            '--exec',
            'printenv',
            'HOME',
            'WSL_DISTRO_NAME',
          ],
          { windowsHide: true, timeout: 10000 },
        );
        const [home, distribution] = stdout.trim().split(/\r?\n/u);
        if (
          !home?.startsWith('/') ||
          !distribution ||
          /[\\/]/u.test(distribution)
        )
          throw new Error('Cannot discover Gemini home');
        homes.push(
          `\\\\wsl.localhost\\${distribution}${home.replaceAll('/', '\\')}\\.gemini`,
        );
      }
      return homes;
    })();
    historyHomes.set(key, pending);
  }
  try {
    return await pending;
  } catch (error) {
    historyHomes.delete(key);
    throw error;
  }
}

/** Maps the selected session's home and cwd onto the configured WSL host without shell interpolation. */
export async function geminiWorkingCommand(
  config: CentralConfig,
  command: string[],
  location: { folder: string; home?: string },
): Promise<{ command: string[]; folder: string; env?: NodeJS.ProcessEnv }> {
  if (path.basename(command[0]!).toLowerCase() !== 'wsl.exe')
    return {
      command,
      folder: location.folder,
      ...(location.home
        ? { env: { ...process.env, GEMINI_CLI_HOME: location.home } }
        : {}),
    };
  const index = command.indexOf('--exec');
  if (index < 1) throw new Error('The WSL Gemini command needs --exec');
  const prefix = command.slice(0, index);
  async function linuxPath(value: string): Promise<string> {
    if (value.startsWith('/')) return value;
    const { stdout } = await exec(
      prefix[0]!,
      [...prefix.slice(1), '--exec', 'wslpath', '-a', '-u', value],
      { windowsHide: true, timeout: 10000 },
    );
    const translated = stdout.trim();
    if (!translated.startsWith('/') || translated.includes('\n'))
      throw new Error('Cannot resolve Gemini path');
    return translated;
  }
  const folder = await linuxPath(location.folder);
  const home = location.home ? await linuxPath(location.home) : undefined;
  return {
    command: [
      ...prefix,
      '--cd',
      folder,
      '--exec',
      ...(home ? ['env', `GEMINI_CLI_HOME=${home}`] : []),
      ...command.slice(index + 1),
    ],
    folder: config.dataDir,
  };
}

/** Resolves a package script on the configured Gemini host, retaining WSL distribution arguments and native provider argv. */
export async function geminiRuntime(
  config: CentralConfig,
  script: 'gemini-catalog.mjs' | 'gemini-run.mjs',
) {
  const provider = config.geminiCommand;
  if (!provider?.[0]) throw new Error('Configure geminiCommand');
  const file = fileURLToPath(new URL(`../scripts/${script}`, import.meta.url));
  if (path.basename(provider[0]).toLowerCase() !== 'wsl.exe')
    return { command: [process.execPath, file], provider };
  const index = provider.indexOf('--exec');
  if (index < 1 || !provider[index + 1])
    throw new Error('The WSL Gemini command needs --exec');
  const prefix = provider.slice(0, index);
  const { stdout } = await exec(
    prefix[0]!,
    [...prefix.slice(1), '--exec', 'wslpath', '-a', '-u', file],
    { windowsHide: true, timeout: 10000 },
  );
  const translated = stdout.trim();
  if (!translated.startsWith('/') || translated.includes('\n'))
    throw new Error('Cannot resolve the Gemini adapter path');
  return {
    command: [
      ...prefix,
      '--exec',
      '/bin/bash',
      '-lc',
      'exec node "$@"',
      'command-central',
      translated,
    ],
    provider: provider.slice(index + 1),
  };
}
