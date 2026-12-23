import * as fsp from 'node:fs/promises';

import type {
  DirEntry,
  FileChunk,
  FileStat,
  ReadOnlyFs,
} from '../../shared/contracts';

/** Diagnostics sink injected into adapters; the composition root decides where it goes. */
export type SourceLogger = (message: string) => void;

// ---------------------------------------------------------------------------
// Helpers shared by the adapters
// ---------------------------------------------------------------------------

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Parses JSON Lines, skipping lines that are not valid JSON. A tail read can
 * start mid-record and the last line can be half written, so a bad line is
 * expected and carries no information the caller could use.
 */
export function parseJsonLines(text: string): unknown[] {
  const entries: unknown[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      entries.push(JSON.parse(trimmed) as unknown);
    } catch {
      // Intentionally skipped: see the doc comment above.
    }
  }
  return entries;
}

/** The whole lines among the at most `maxBytes` that end at `endByte` of a content of `size` bytes. */
async function chunkBefore(
  size: number,
  endByte: number | null,
  maxBytes: number,
  read: (from: number, to: number) => Promise<Buffer>,
): Promise<FileChunk> {
  const end = Math.min(size, endByte ?? size);
  const start = end - Math.min(end, maxBytes);
  // One byte more shows whether the chunk starts at a line boundary.
  const from = Math.max(0, start - 1);
  const content = await read(from, end);
  const chunkEnd = from + content.length;
  const bytes = content.subarray(start - from);
  if (start === 0 || content[0] === 0x0a)
    return {
      text: bytes.toString('utf8'),
      startByte: start,
      endByte: chunkEnd,
    };
  // The cut lands mid-line: drop everything up to the first newline.
  // A chunk whose only newline ends it lies inside one long line, which is skipped.
  const firstNewline = bytes.indexOf(0x0a);
  return firstNewline === -1 || firstNewline === bytes.length - 1
    ? { text: '', startByte: start, endByte: chunkEnd }
    : {
        text: bytes.subarray(firstNewline + 1).toString('utf8'),
        startByte: start + firstNewline + 1,
        endByte: chunkEnd,
      };
}

/** Reads a content that is already in memory in the way a file is read from its end. */
export function memoryChunks(
  content: Buffer,
): Pick<ReadOnlyFs, 'readChunkBefore'> {
  return {
    readChunkBefore: (_path, endByte, maxBytes) =>
      chunkBefore(content.length, endByte, maxBytes, (from, to) =>
        Promise.resolve(content.subarray(from, to)),
      ),
  };
}

// ---------------------------------------------------------------------------
// ReadOnlyFs
// ---------------------------------------------------------------------------

class NodeReadOnlyFs implements ReadOnlyFs {
  async stat(filePath: string): Promise<FileStat | null> {
    try {
      const stats = await fsp.stat(filePath);
      return {
        sizeBytes: stats.size,
        mtimeMs: stats.mtimeMs,
        isFile: stats.isFile(),
        isDirectory: stats.isDirectory(),
      };
    } catch (error) {
      // Only "does not exist" is absence. Access denied and friends are
      // unknown and must reach the caller as errors (never as "not found").
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async readText(filePath: string): Promise<string> {
    return fsp.readFile(filePath, 'utf8');
  }

  readBytes(filePath: string): Promise<Buffer> {
    return fsp.readFile(filePath);
  }

  async readTail(filePath: string, maxBytes: number): Promise<string> {
    return (await this.readChunkBefore(filePath, null, maxBytes)).text;
  }

  async readChunkBefore(
    filePath: string,
    endByte: number | null,
    maxBytes: number,
  ): Promise<FileChunk> {
    const handle = await fsp.open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      return await chunkBefore(size, endByte, maxBytes, async (from, to) => {
        const buffer = Buffer.alloc(to - from);
        let filled = 0;
        while (filled < buffer.length) {
          const { bytesRead } = await handle.read(
            buffer,
            filled,
            buffer.length - filled,
            from + filled,
          );
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        return buffer.subarray(0, filled);
      });
    } finally {
      await handle.close();
    }
  }

  async listDir(dirPath: string): Promise<readonly DirEntry[]> {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
    }));
  }
}

export function createNodeReadOnlyFs(): ReadOnlyFs {
  return new NodeReadOnlyFs();
}
