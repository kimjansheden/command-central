import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

import type {
  DirEntry,
  FileChunk,
  FileStat,
  ReadOnlyFs,
} from '../../../shared/contracts';
export type SpyOp =
  | 'stat'
  | 'readText'
  | 'readBytes'
  | 'readTail'
  | 'readChunkBefore'
  | 'listDir';

export interface SpyCall {
  readonly op: SpyOp;
  readonly path: string;
}

/** Records every call made through a ReadOnlyFs; wraps the real one. */
export class SpyFs implements ReadOnlyFs {
  readonly calls: SpyCall[] = [];

  constructor(private readonly inner: ReadOnlyFs) {}

  stat(filePath: string): Promise<FileStat | null> {
    this.calls.push({ op: 'stat', path: filePath });
    return this.inner.stat(filePath);
  }
  readText(filePath: string): Promise<string> {
    this.calls.push({ op: 'readText', path: filePath });
    return this.inner.readText(filePath);
  }
  readBytes(filePath: string): Promise<Buffer> {
    this.calls.push({ op: 'readBytes', path: filePath });
    return this.inner.readBytes(filePath);
  }
  readTail(filePath: string, maxBytes: number): Promise<string> {
    this.calls.push({ op: 'readTail', path: filePath });
    return this.inner.readTail(filePath, maxBytes);
  }
  readChunkBefore(
    filePath: string,
    endByte: number | null,
    maxBytes: number,
  ): Promise<FileChunk> {
    this.calls.push({ op: 'readChunkBefore', path: filePath });
    return this.inner.readChunkBefore(filePath, endByte, maxBytes);
  }
  listDir(dirPath: string): Promise<readonly DirEntry[]> {
    this.calls.push({ op: 'listDir', path: dirPath });
    return this.inner.listDir(dirPath);
  }
}

/** A ReadOnlyFs that throws `code` for every call on paths matching `matches`. */
export function failingFs(
  inner: ReadOnlyFs,
  matches: (filePath: string) => boolean,
  code = 'EACCES',
): ReadOnlyFs {
  const fail = (filePath: string): Error | null =>
    matches(filePath)
      ? Object.assign(new Error(`${code}: simulated failure`), { code })
      : null;
  return {
    stat: (p) => {
      const error = fail(p);
      return error ? Promise.reject(error) : inner.stat(p);
    },
    readText: (p) => {
      const error = fail(p);
      return error ? Promise.reject(error) : inner.readText(p);
    },
    readBytes: (p) => {
      const error = fail(p);
      return error ? Promise.reject(error) : inner.readBytes(p);
    },
    readTail: (p, n) => {
      const error = fail(p);
      return error ? Promise.reject(error) : inner.readTail(p, n);
    },
    readChunkBefore: (p, end, n) => {
      const error = fail(p);
      return error ? Promise.reject(error) : inner.readChunkBefore(p, end, n);
    },
    listDir: (p) => {
      const error = fail(p);
      return error ? Promise.reject(error) : inner.listDir(p);
    },
  };
}

export interface FileFingerprint {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

/** SHA-256, size and mtime of every file under `dir` (relative path -> fingerprint). */
export async function fingerprintTree(
  dir: string,
): Promise<Map<string, FileFingerprint>> {
  const result = new Map<string, FileFingerprint>();
  async function walk(current: string): Promise<void> {
    for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        const [bytes, stats] = await Promise.all([
          fsp.readFile(full),
          fsp.stat(full),
        ]);
        result.set(path.relative(dir, full), {
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: stats.size,
          mtimeMs: stats.mtimeMs,
        });
      }
    }
  }
  await walk(dir);
  return result;
}
