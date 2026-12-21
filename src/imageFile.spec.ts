import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { MAX_IMAGE_BYTES, readImageFile } from './imageFile';

let folder = '';
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'cc-image-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

it('returns an image as base64 with its type and name', async () => {
  const file = path.join(folder, 'Shot.PNG');
  await writeFile(file, Buffer.from([1, 2, 3]));
  expect(await readImageFile(file)).toEqual({
    name: 'Shot.PNG',
    mime: 'image/png',
    data: 'AQID',
  });
});

it('refuses other file types, missing files and oversized images', async () => {
  const text = path.join(folder, 'secret.txt');
  await writeFile(text, 'x');
  await expect(readImageFile(text)).rejects.toThrow('Not an image file');
  await expect(readImageFile(path.join(folder, 'no.png'))).rejects.toThrow(
    'The image is gone',
  );
  const big = path.join(folder, 'big.jpg');
  await writeFile(big, Buffer.alloc(MAX_IMAGE_BYTES + 1));
  await expect(readImageFile(big)).rejects.toThrow('The image is too large');
});
