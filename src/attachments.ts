import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * Files attached to a reply. Each upload is stored once under the data
 * directory's `attachments/<id>/` folder, and a reply refers to it by id. The
 * delivered message lists the stored paths, so the receiving agent reads the
 * files from this computer's disk and the bridge carries only text.
 */

/** The largest attached file, decoded. */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/** The largest upload body: base64 of the largest file plus its JSON envelope. */
export const MAX_UPLOAD_BODY_BYTES =
  Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 64 * 1024;

const UploadSchema = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().max(200).default(''),
  data: z.base64(),
});

export type StoredAttachment = {
  id: string;
  name: string;
  sizeBytes: number;
};

/** A file name that is one plain path segment on every platform. */
export function safeFileName(name: string): string {
  const cleaned = path
    .basename(name.replaceAll('\\', '/'))
    .replace(/[<>:"/\\|?*]|\p{Cc}/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
  return cleaned || 'bilaga';
}

function attachmentRoot(dataDir: string): string {
  return path.join(dataDir, 'attachments');
}

/** Stores one upload; null when the body is not a valid upload or is too large. */
export async function saveAttachment(
  dataDir: string,
  value: unknown,
): Promise<StoredAttachment | null> {
  const parsed = UploadSchema.safeParse(value);
  if (!parsed.success) return null;
  const bytes = Buffer.from(parsed.data.data, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_ATTACHMENT_BYTES) return null;
  const id = randomUUID();
  const name = safeFileName(parsed.data.name);
  const folder = path.join(attachmentRoot(dataDir), id);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, name), bytes, { flag: 'wx' });
  return { id, name, sizeBytes: bytes.length };
}

export type AttachmentFile = { path: string; sizeBytes: number };

/** The stored file for each id, in order; throws when one is missing. */
export async function attachmentFiles(
  dataDir: string,
  ids: readonly string[],
): Promise<AttachmentFile[]> {
  return Promise.all(
    ids.map(async (id) => {
      const folder = path.join(attachmentRoot(dataDir), z.uuid().parse(id));
      const [name] = await readdir(folder);
      if (!name) throw new Error(`Attachment ${id} is missing`);
      const file = path.join(folder, name);
      return { path: file, sizeBytes: (await stat(file)).size };
    }),
  );
}

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** The reply text with its attachments listed by path. */
export function withAttachments(
  message: string,
  files: readonly AttachmentFile[],
): string {
  if (files.length === 0) return message;
  const lines = files.map((file) => `- ${file.path} (${size(file.sizeBytes)})`);
  const block = `Bifogade filer, sparade på datorn:\n${lines.join('\n')}`;
  return message.trim() ? `${message}\n\n${block}` : block;
}
