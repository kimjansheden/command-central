import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NormalizedPath,
  SourceReadResult,
} from '../chat-core/shared/contracts.ts';
import { normalizePath } from '../chat-core/main/sources/paths.ts';
import {
  projectFolders,
  requireCodexProject,
  startFolder,
} from './startFolders';
import { Refused } from './refused';

// The disk answers unless a test says otherwise.
vi.mock('node:fs/promises', async (importOriginal) => {
  const disk = await importOriginal<typeof import('node:fs/promises')>();
  return { ...disk, realpath: vi.fn(disk.realpath) };
});

// All names and folders are invented.
function codexResult(projects: Record<string, string[]>): SourceReadResult {
  return {
    ok: true,
    source: 'codex',
    readAtMs: 30,
    chats: [],
    codexProjects: Object.entries(projects).map(([name, roots]) => ({
      id: `synthetic-${name}`,
      name,
      roots: roots as NormalizedPath[],
    })),
  };
}

let temporary: string;
beforeEach(async () => {
  temporary = await realpath(
    await mkdtemp(path.join(os.tmpdir(), 'central-start-folder-')),
  );
});
afterEach(async () => {
  await rm(temporary, { recursive: true, force: true });
});

/** Makes a folder in the temporary one and gives it as the chat list writes it. */
async function listed(name: string): Promise<NormalizedPath> {
  await mkdir(path.join(temporary, name));
  return normalizePath(path.join(temporary, name))!;
}

// The chat list writes a folder in a form that only Windows reads as a full path.
describe.runIf(process.platform === 'win32')('projectFolders', () => {
  it('offers each folder once, with Codex projects first and by name', async () => {
    const [zebra, apple, other] = await Promise.all(
      ['zebra', 'apple', 'Other'].map(listed),
    );
    const offered = await projectFolders(
      [
        codexResult({ Zebra: [zebra!, apple!], Apple: [apple!] }),
        {
          ok: false,
          source: 'claude',
          attemptedAtMs: 30,
          error: 'Synthetic failure',
        },
      ],
      [
        { project: 'Zebra' },
        { project: zebra! },
        { project: other! },
        { project: path.join(temporary, 'Other') },
      ],
    );
    expect(offered).toEqual([
      { name: 'Apple', folder: apple, codex: true },
      { name: 'Zebra', folder: zebra, codex: true },
      { name: other, folder: other },
    ]);
  });

  it('leaves out what no chat can be started in', async () => {
    const chatgpt = await listed('.chatgpt-projects');
    const missing = normalizePath(path.join(temporary, 'missing'))!;
    expect(
      await projectFolders(
        [
          codexResult({
            Rootless: [],
            Linux: ['wsl/ubuntu/home/user/app'],
            Share: ['unc/server/share/app'],
            ChatGPT: [`${chatgpt}/synthetic`],
            Missing: [missing],
          }),
        ],
        [
          { project: 'Rootless' },
          { project: 'Utan projekt' },
          { project: 'wsl/ubuntu/home/user/other' },
          { project: `${missing}-too` },
        ],
      ),
    ).toEqual([]);
  });
});

describe('requireCodexProject', () => {
  const saved = [
    codexResult({ Apple: ['c:/work/apple'], Share: ['unc/server/share/app'] }),
  ];
  const start = (provider: string, folder: string, results = saved) =>
    requireCodexProject({ provider, folder }, results);

  it('accepts a saved project however its folder is written, on a share too', async () => {
    for (const folder of [
      'c:/work/apple',
      'C:\\Work\\Apple\\',
      '\\\\server\\share\\app',
    ])
      await expect(start('codex', folder)).resolves.toBeUndefined();
  });

  it('accepts a link to a saved project', async () => {
    const project = await listed('project');
    const link = path.join(temporary, 'link');
    await symlink(path.join(temporary, 'project'), link, 'junction');
    await expect(
      start('codex', link, [codexResult({ Linked: [project] })]),
    ).resolves.toBeUndefined();
  });

  it('refuses another folder for Codex only, and says what to do', async () => {
    const refused = start('codex', 'c:/work/other');
    await expect(refused).rejects.toThrow(Refused);
    await expect(refused).rejects.toThrow('Välj ett av projekten');
    await expect(start('claude', 'c:/work/other')).resolves.toBeUndefined();
  });

  it('leaves the answer to the launcher when no project is known', async () => {
    await expect(
      start('codex', 'c:/work/other', [codexResult({})]),
    ).resolves.toBeUndefined();
  });
});

describe('startFolder', () => {
  it.runIf(process.platform === 'win32')(
    'gives a folder the spelling it has on disk, however it is written, and leaves a link alone',
    async () => {
      const folder = path.join(temporary, 'Mixed Case');
      await mkdir(folder);
      for (const written of [normalizePath(folder)!, folder.toLowerCase()])
        expect(await startFolder(written)).toBe(folder);
      const link = path.join(temporary, 'link');
      await symlink(folder, link, 'junction');
      expect(await startFolder(link)).toBe(link);
    },
  );

  it('uses a folder as written when it exists but cannot be looked up', async () => {
    vi.mocked(realpath).mockRejectedValueOnce(new Error('Synthetic failure'));
    expect(await startFolder(temporary)).toBe(temporary);
  });

  it('refuses a folder that is missing or is a file, by its path', async () => {
    const file = path.join(temporary, 'file.txt');
    await writeFile(file, 'Synthetic');
    for (const folder of [file, path.join(temporary, 'missing')]) {
      const start = startFolder(folder);
      await expect(start).rejects.toThrow(Refused);
      await expect(start).rejects.toThrow(folder);
    }
  });
});
