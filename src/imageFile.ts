import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Reads one image from this computer's disk for the reading view. Messages
 * name images by path (an attached file, a screenshot the agent made), and a
 * phone cannot open that path, so the server returns the bytes as base64.
 */

/** The largest image returned, so one preview stays small on the phone's link. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

export type ImageFile = { name: string; mime: string; data: string };

/** The file as an image, or an error whose message says why it is not shown. */
export async function readImageFile(file: string): Promise<ImageFile> {
  const mime = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!mime) throw new Error('Not an image file');
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Error('The image is gone');
  if (info.size > MAX_IMAGE_BYTES) throw new Error('The image is too large');
  return {
    name: path.basename(file),
    mime,
    data: (await readFile(file)).toString('base64'),
  };
}
