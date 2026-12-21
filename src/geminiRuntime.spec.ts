import { beforeEach, expect, it, vi } from 'vitest';
import {
  geminiRuntime,
  geminiWorkingCommand,
  geminiHistoryHomes,
} from './geminiRuntime';
import type { CentralConfig } from './config';

const translate = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return {
    execFile: Object.assign(vi.fn(), { [promisify.custom]: translate }),
  };
});
const config: CentralConfig = {
  dataDir: 'C:/Synthetic',
  orderRegisterDir: 'C:/Synthetic',
  codexHome: 'C:/Synthetic',
  claudeSessionRoots: [],
  claudeTranscriptRoot: 'C:/Synthetic',
  relations: [],
  geminiCommand: ['synthetic-gemini', '--prefix'],
};
beforeEach(() => vi.resetAllMocks());

it('keeps native provider arguments and uses the package-owned runner', async () => {
  const runtime = await geminiRuntime(config, 'gemini-run.mjs');
  expect(runtime.command[0]).toBe(process.execPath);
  expect(runtime.command[1]).toMatch(/gemini-run\.mjs$/);
  expect(runtime.provider).toEqual(config.geminiCommand);
  expect(translate).not.toHaveBeenCalled();
});
it('translates the package path in the selected WSL distribution without evaluating provider arguments', async () => {
  translate.mockResolvedValue({ stdout: '/synthetic mount/adapter.mjs\n' });
  const runtime = await geminiRuntime(
    {
      ...config,
      geminiCommand: [
        'wsl.exe',
        '--distribution',
        'Synthetic Linux',
        '--exec',
        '/synthetic/gemini',
        '--prefix',
      ],
    },
    'gemini-run.mjs',
  );
  expect(translate.mock.calls[0]![1]).toEqual(
    expect.arrayContaining([
      '--distribution',
      'Synthetic Linux',
      '--exec',
      'wslpath',
      '-a',
      '-u',
    ]),
  );
  expect(runtime.command).toEqual([
    'wsl.exe',
    '--distribution',
    'Synthetic Linux',
    '--exec',
    '/bin/bash',
    '-lc',
    'exec node "$@"',
    'command-central',
    '/synthetic mount/adapter.mjs',
  ]);
  expect(runtime.provider).toEqual(['/synthetic/gemini', '--prefix']);
});
it('rejects missing WSL executables and unexpected path-converter output', async () => {
  await expect(
    geminiRuntime(
      { ...config, geminiCommand: ['wsl.exe', '--exec'] },
      'gemini-run.mjs',
    ),
  ).rejects.toThrow();
  translate.mockResolvedValue({ stdout: '/path\nsecond-line' });
  await expect(
    geminiRuntime(
      { ...config, geminiCommand: ['wsl.exe', '--exec', 'gemini'] },
      'gemini-run.mjs',
    ),
  ).rejects.toThrow();
});

it('resumes the enumerated WSL session in its own home and project without shell interpolation', async () => {
  translate
    .mockResolvedValueOnce({ stdout: '/synthetic/project\n' })
    .mockResolvedValueOnce({ stdout: '/synthetic/.gemini\n' });
  const launch = await geminiWorkingCommand(
    config,
    [
      'wsl.exe',
      '--distribution',
      'Synthetic Linux',
      '--exec',
      '/synthetic/gemini',
      '--resume',
      'synthetic-id',
    ],
    { folder: 'C:/Synthetic/project', home: 'C:/Synthetic/.gemini' },
  );
  expect(launch).toEqual({
    folder: config.dataDir,
    command: [
      'wsl.exe',
      '--distribution',
      'Synthetic Linux',
      '--cd',
      '/synthetic/project',
      '--exec',
      'env',
      'GEMINI_CLI_HOME=/synthetic/.gemini',
      '/synthetic/gemini',
      '--resume',
      'synthetic-id',
    ],
  });
  expect(translate).toHaveBeenCalledTimes(2);
});

it('discovers only the configured WSL distribution and honors explicit history homes', async () => {
  translate.mockResolvedValue({
    stdout: '/home/synthetic\nSynthetic Distro\n',
  });
  const homes = await geminiHistoryHomes({
    ...config,
    geminiCommand: [
      'wsl.exe',
      '--distribution',
      'Synthetic Distro',
      '--exec',
      '/synthetic/gemini',
    ],
  });
  expect(homes.at(-1)).toBe(
    '\\\\wsl.localhost\\Synthetic Distro\\home\\synthetic\\.gemini',
  );
  expect(await geminiHistoryHomes({ ...config, geminiHomes: [] })).toEqual([]);
});
