import { expect, it } from 'vitest';
import { readJsonProcess } from './jsonProcess';
import { mkdtemp, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

it('ignores diagnostics and joins records split across stdout chunks', async () => {
  const source = `process.stdout.write('diagnostic\\n{"ignored":true}\\n{"metadata":'); setTimeout(() => process.stdout.write('"synthetic"}\\n'), 20); setInterval(() => {}, 1000);`;
  const result = await readJsonProcess(
    [process.execPath, '-e', source],
    '',
    (value) => {
      const entry = value as { metadata?: string };
      return entry.metadata ? value : undefined;
    },
  );
  expect(result).toEqual({ metadata: 'synthetic' });
});

it('runs project-aware metadata in the explicitly selected directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'central-json-cwd-'));
  try {
    const result = (await readJsonProcess(
      [
        process.execPath,
        '-e',
        'console.log(JSON.stringify({cwd:process.cwd()}))',
      ],
      '',
      (value) => value,
      true,
      root,
    )) as { cwd: string };
    expect(realpathSync.native(result.cwd)).toBe(realpathSync.native(root));
  } finally {
    expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(root)).toMatch(/^central-json-cwd-/);
    await rm(root, { recursive: true, force: true });
  }
});

it('can execute an EOF-terminated metadata script and rejects early process exit', async () => {
  expect(
    await readJsonProcess(
      [process.execPath, '--input-type=module'],
      'console.log(JSON.stringify({metadata: "synthetic"}));',
      (value) => value,
      true,
    ),
  ).toEqual({ metadata: 'synthetic' });
  await expect(
    readJsonProcess(
      [process.execPath, '-e', 'process.exit(2)'],
      '',
      (value) => value,
    ),
  ).rejects.toThrow('exited');
});
