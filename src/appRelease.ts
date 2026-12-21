import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * The Android app's latest release, as `mobile/scripts/build-android.ps1`
 * records it in `latest.json` beside the signed APK. The phone compares the
 * version with its own, checks the download's SHA-256 and size, and Android
 * installs it only when it is signed with the installed app's certificate and
 * has a higher version code.
 */

/** A larger file is refused instead of being sent to a phone. */
export const MAX_APK_BYTES = 200 * 1024 * 1024;

const ReleaseRecord = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string().regex(/^\d+\.\d+\.\d+$/),
  file: z.string().regex(/^CommandCentral-\d+\.\d+\.\d+\.apk$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive().max(MAX_APK_BYTES),
});

export type AppRelease = z.infer<typeof ReleaseRecord> & { path: string };

/** The recorded release whose APK is present with the recorded size, or null. */
export async function latestRelease(
  directory: string,
): Promise<AppRelease | null> {
  let record: unknown;
  try {
    // Windows PowerShell writes UTF-8 with a byte-order mark.
    const text = await readFile(path.join(directory, 'latest.json'), 'utf8');
    record = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  const parsed = ReleaseRecord.safeParse(record);
  if (!parsed.success) return null;
  const file = path.join(directory, parsed.data.file);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile() || info.size !== parsed.data.sizeBytes) return null;
  return { ...parsed.data, path: file };
}
