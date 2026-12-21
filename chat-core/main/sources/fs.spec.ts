import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import './__fixtures__/slowDisk';

import { createNodeReadOnlyFs, parseJsonLines } from './fs';
import { makeTempDir, removeTempDirs } from './__fixtures__/tempDir';

afterEach(removeTempDirs);

describe('NodeReadOnlyFs', () => {
  const fs = createNodeReadOnlyFs();

  it('reports a missing file as null but an unreadable path as an error', async () => {
    const dir = await makeTempDir();
    expect(await fs.stat(path.join(dir, 'missing.txt'))).toBeNull();
    // A file used as a directory: "not a directory" is absence, a read of a directory is an error.
    await fsp.writeFile(path.join(dir, 'f.txt'), 'x');
    expect(await fs.stat(path.join(dir, 'f.txt', 'child'))).toBeNull();
    await expect(fs.readText(dir)).rejects.toThrow();
  });

  it('readTail returns the whole file when it fits', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'a.jsonl');
    await fsp.writeFile(file, 'one\ntwo\nthree\n');
    expect(await fs.readTail(file, 1000)).toBe('one\ntwo\nthree\n');
  });

  it('readTail drops the first partial line when it cuts mid-file', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'a.jsonl');
    await fsp.writeFile(file, 'first line\nsecond\nthird\n');
    // 10 bytes = "ond\nthird\n": the cut lands inside "second".
    expect(await fs.readTail(file, 10)).toBe('third\n');
  });

  it('readTail returns an empty string when the cut leaves no complete line', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'a.jsonl');
    await fsp.writeFile(file, 'a-very-long-single-line-without-newline');
    expect(await fs.readTail(file, 5)).toBe('');
  });

  it('readChunkBefore ends at the given byte and starts at a line boundary', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'a.jsonl');
    await fsp.writeFile(file, 'first line\nsecond\nthird\n');
    expect(await fs.readChunkBefore(file, 18, 12)).toEqual({
      text: 'second\n',
      startByte: 11,
      endByte: 18,
    });
    expect(await fs.readChunkBefore(file, 11, 100)).toEqual({
      text: 'first line\n',
      startByte: 0,
      endByte: 11,
    });
    // A chunk that starts exactly at a line boundary keeps its first line.
    expect(await fs.readChunkBefore(file, null, 13)).toEqual({
      text: 'second\nthird\n',
      startByte: 11,
      endByte: 24,
    });
  });

  it('readChunkBefore moves past a chunk that lies inside one long line', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'a.jsonl');
    await fsp.writeFile(file, `a\n${'x'.repeat(20)}\nb\n`);
    // The 8 bytes before byte 23 end with the long line's newline and hold nothing else.
    expect(await fs.readChunkBefore(file, 23, 8)).toEqual({
      text: '',
      startByte: 15,
      endByte: 23,
    });
  });

  it('listDir reports files and directories', async () => {
    const dir = await makeTempDir();
    await fsp.mkdir(path.join(dir, 'sub'));
    await fsp.writeFile(path.join(dir, 'f.txt'), 'x');
    const entries = await fs.listDir(dir);
    expect(
      entries.map((e) => [e.name, e.isFile, e.isDirectory]).sort(),
    ).toEqual([
      ['f.txt', true, false],
      ['sub', false, true],
    ]);
  });
});

describe('parseJsonLines', () => {
  it('skips blank and invalid lines', () => {
    expect(parseJsonLines('{"a":1}\n\nnot json\n{"b":2}')).toEqual([
      { a: 1 },
      { b: 2 },
    ]);
  });
});
