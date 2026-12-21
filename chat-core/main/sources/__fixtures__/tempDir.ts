import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const created: string[] = [];

/** A fresh temp directory, removed by `removeTempDirs()` (call it in afterEach). */
export async function makeTempDir(
  prefix = 'central-sources-',
): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Schedules a path (that need not exist yet) for removal by `removeTempDirs()`. */
export function registerTempDir(dir: string): string {
  created.push(dir);
  return dir;
}

export async function removeTempDirs(): Promise<void> {
  for (const dir of created.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** Writes `content` (creating parents) and sets its mtime to `ageMs` before `nowMs`. */
export async function writeAged(
  filePath: string,
  content: string,
  nowMs: number,
  ageMs: number,
): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content);
  const when = new Date(nowMs - ageMs);
  await fsp.utimes(filePath, when, when);
}
