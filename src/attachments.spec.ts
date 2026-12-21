import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  attachmentFiles,
  safeFileName,
  saveAttachment,
  withAttachments,
} from './attachments';

let dataDir: string;
beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'central-attachments-'));
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const upload = (name: string, content: string) => ({
  name,
  type: 'text/plain',
  data: Buffer.from(content).toString('base64'),
});

it('keeps a file name to one plain path segment', () => {
  expect(safeFileName('..\\..\\Windows\\win.ini')).toBe('win.ini');
  expect(safeFileName('a/b/c:d?.png')).toBe('c_d_.png');
  expect(safeFileName('  ...  ')).toBe('bilaga');
});

it('stores an upload and resolves it by id for the reply', async () => {
  const stored = await saveAttachment(dataDir, upload('note.txt', 'synthetic'));
  expect(stored).toMatchObject({ name: 'note.txt', sizeBytes: 9 });
  const files = await attachmentFiles(dataDir, [stored!.id]);
  expect(files).toEqual([
    {
      path: path.join(dataDir, 'attachments', stored!.id, 'note.txt'),
      sizeBytes: 9,
    },
  ]);
  expect(withAttachments('Se filen.', files)).toBe(
    `Se filen.\n\nBifogade filer, sparade på datorn:\n- ${files[0]!.path} (1 kB)`,
  );
  expect(withAttachments('', files)).toMatch(/^Bifogade filer/);
  expect(withAttachments('Bara text.', [])).toBe('Bara text.');
});

it('refuses an empty, malformed or unknown attachment', async () => {
  expect(await saveAttachment(dataDir, upload('empty.txt', ''))).toBeNull();
  expect(
    await saveAttachment(dataDir, { name: 'x', data: 'not base64!' }),
  ).toBeNull();
  await expect(
    attachmentFiles(dataDir, ['00000000-0000-4000-8000-000000000001']),
  ).rejects.toThrow();
  await expect(attachmentFiles(dataDir, ['../../etc'])).rejects.toThrow();
});
