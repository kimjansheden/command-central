import { expect, it } from 'vitest';
import { isFullPath } from '../shared/fullPath';

it('tells a full path from a name and from a relative path', () => {
  for (const path of [
    'C:\\Work\\app',
    ' c:/work/app',
    '\\\\server\\share',
    '/home/user',
  ])
    expect(isFullPath(path)).toBe(true);
  for (const text of ['', '  ', 'Synthetic project', 'work/app', 'C:app'])
    expect(isFullPath(text)).toBe(false);
});
