import { describe, expect, it } from 'vitest';

import type { NormalizedPath } from '../../shared/contracts';
import { normalizePath, registryAliases, toWindowsPath } from './paths';

const n = (value: string): NormalizedPath => value as NormalizedPath;

describe('normalizePath', () => {
  const cases: readonly [string, string, string | null][] = [
    // [description, input, expected]
    [
      'extended-length drive path',
      '\\\\?\\C:\\Users\\Example\\Proj',
      'c:/users/example/proj',
    ],
    [
      'extended-length UNC to WSL',
      '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\example\\x',
      'wsl/ubuntu/home/example/x',
    ],
    [
      'extended-length UNC to another server',
      '\\\\?\\UNC\\server\\share\\x',
      'unc/server/share/x',
    ],
    [
      'Windows-ified WSL mount',
      'C:\\mnt\\c\\Workspace\\Foo',
      'c:/workspace/foo',
    ],
    ['Windows-ified WSL mount, other drive', 'D:\\mnt\\d\\Data', 'd:/data'],
    [
      'Windows-ified WSL home',
      'C:\\home\\example\\Workspace',
      'wsl/ubuntu/home/example/workspace',
    ],
    ['WSL mount path', '/mnt/c/Workspace/x', 'c:/workspace/x'],
    ['WSL mount root', '/mnt/c', 'c:'],
    [
      'POSIX home path',
      '/home/example/Workspace',
      'wsl/ubuntu/home/example/workspace',
    ],
    ['wsl$ UNC', '\\\\wsl$\\Ubuntu\\home\\example', 'wsl/ubuntu/home/example'],
    [
      'wsl.localhost UNC with a dotted distro',
      '\\\\wsl.localhost\\Ubuntu-22.04\\home',
      'wsl/ubuntu-22.04/home',
    ],
    [
      'trailing slash',
      'C:\\Workspace\\Example-Repo\\',
      'c:/workspace/example-repo',
    ],
    ['mixed case and slashes', 'c:/Mixed\\CASE/Path', 'c:/mixed/case/path'],
    ['drive root', 'C:\\', 'c:'],
    ['plain UNC share', '\\\\Server\\Share\\Dir', 'unc/server/share/dir'],
    ['repeated slashes', 'C:\\\\a\\\\b', 'c:/a/b'],
    ['relative with backslashes', 'Workspace\\foo', null],
    ['relative dot path', './x', null],
    ['bare name', 'foo', null],
    ['drive-relative', 'c:foo', null],
    ['UNC without a share', '//onlyhost', null],
    ['empty', '', null],
    ['whitespace', '   ', null],
  ];

  it.each(cases)('%s', (_description, input, expected) => {
    expect(normalizePath(input)).toBe(expected);
  });

  it('uses the injected default distro for bare POSIX paths', () => {
    expect(normalizePath('/home/example/x', { defaultDistro: 'Debian' })).toBe(
      'wsl/debian/home/example/x',
    );
  });

  it('is stable: normalizing the Windows form of a normalized drive path changes nothing', () => {
    const once = normalizePath('C:\\Workspace\\App') as NormalizedPath;
    expect(normalizePath(toWindowsPath(once))).toBe(once);
  });
});

describe('registryAliases', () => {
  const anchors = [n('c:'), n('c:/users/someone/onedrive')];

  it('expands a relative path to one alias per anchor', () => {
    expect(registryAliases('Workspace\\App Name', anchors)).toEqual([
      'c:/workspace/app name',
      'c:/users/someone/onedrive/workspace/app name',
    ]);
  });

  it('keeps an absolute path as its single alias', () => {
    expect(
      registryAliases(
        '\\\\wsl.localhost\\Ubuntu\\home\\example\\Proj',
        anchors,
      ),
    ).toEqual(['wsl/ubuntu/home/example/proj']);
  });

  it('returns nothing for an empty path and de-duplicates repeated anchors', () => {
    expect(registryAliases('  ', anchors)).toEqual([]);
    expect(registryAliases('./x/', [n('c:'), n('c:')])).toEqual(['c:/x']);
  });
});

describe('toWindowsPath', () => {
  it.each([
    ['c:/workspace/app', 'C:\\workspace\\app'],
    ['c:', 'C:\\'],
    ['wsl/ubuntu/home/example', '\\\\wsl.localhost\\ubuntu\\home\\example'],
    ['wsl/ubuntu', '\\\\wsl.localhost\\ubuntu'],
    ['unc/server/share/x', '\\\\server\\share\\x'],
  ])('%s -> %s', (input, expected) => {
    expect(toWindowsPath(n(input))).toBe(expected);
  });

  it('rejects a value that was not produced by normalizePath', () => {
    expect(() => toWindowsPath(n('relative/path'))).toThrow();
  });
});
