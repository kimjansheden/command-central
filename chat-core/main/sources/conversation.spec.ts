import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { ConversationItem, ToolResult } from '../../shared/contracts';
import { makeTempDir, removeTempDirs } from './__fixtures__/tempDir';
import {
  editDiff,
  MAX_DELTA_BYTES,
  messageText,
  PAGE_ITEMS,
  parseCursor,
  readJsonlDelta,
  readJsonlPage,
  reasoningText,
  toolTitle,
} from './conversation';
import { createNodeReadOnlyFs } from './fs';

afterEach(removeTempDirs);

const fs = createNodeReadOnlyFs();

/**
 * Synthetic entries: `{ n }` is a message, `{ call }` a tool call and
 * `{ result }` the outcome of that call; anything else is noise.
 */
function readEntry(entry: unknown): (ConversationItem | ToolResult)[] {
  const line = entry as { n?: number; call?: string; result?: string };
  if (typeof line.n === 'number')
    return [{ id: `m${line.n}`, kind: 'user', text: `m${line.n}`, atMs: null }];
  if (line.call)
    return [
      {
        id: line.call,
        kind: 'tool',
        text: 'synthetic call',
        atMs: null,
        tool: { name: 'Bash', input: 'ls', output: '', status: null },
      },
    ];
  if (line.result)
    return [{ resultFor: line.result, output: 'listing', failed: false }];
  return [];
}

async function transcript(lines: readonly unknown[]): Promise<string> {
  const file = path.join(await makeTempDir(), 'transcript.jsonl');
  await fsp.writeFile(
    file,
    lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
  );
  return file;
}

describe('readJsonlPage', () => {
  it('pages from the end without overlap until the start of the file', async () => {
    const lines = Array.from({ length: 120 }, (_, n) =>
      n % 3 === 0 ? { noise: true } : { n },
    );
    const file = await transcript(lines);
    const seen: string[] = [];
    let before: number | null = null;
    let pages = 0;
    do {
      const page = await readJsonlPage(fs, file, before, readEntry);
      expect(page.items.length).toBeLessThanOrEqual(PAGE_ITEMS);
      seen.unshift(...page.items.map((item) => item.id));
      before = parseCursor(page.before ?? undefined, 'b');
      pages += 1;
    } while (before !== null);
    expect(pages).toBe(2);
    expect(seen).toEqual(
      lines.flatMap((line) => ('n' in line ? [`m${line.n}`] : [])),
    );
  });

  it('fills a tool call with the result recorded on a later line', async () => {
    const file = await transcript([
      { call: 'call-1' },
      { noise: true },
      { result: 'call-1' },
      { call: 'call-2' },
    ]);
    const page = await readJsonlPage(fs, file, null, readEntry);
    expect(page.items.map((item) => [item.id, item.tool])).toEqual([
      [
        'call-1',
        { name: 'Bash', input: 'ls', output: 'listing', status: 'completed' },
      ],
      ['call-2', { name: 'Bash', input: 'ls', output: '', status: null }],
    ]);
  });

  it('returns the end of the last complete line as the change cursor', async () => {
    const file = await transcript([{ n: 1 }, { n: 2 }]);
    const size = (await fsp.stat(file)).size;
    await fsp.appendFile(file, '{"n": 3');
    const page = await readJsonlPage(fs, file, null, readEntry);
    expect(page.after).toBe(`b${size}`);
    expect(page.items.map((item) => item.id)).toEqual(['m1', 'm2']);
  });

  it('reads a line longer than one chunk whole and keeps paging past it', async () => {
    const file = await transcript([
      { n: 1 },
      { n: 2, pasted: 'x'.repeat(600 * 1024) },
      { noise: 'y'.repeat(300 * 1024) },
      { n: 3 },
    ]);
    const page = await readJsonlPage(fs, file, null, readEntry);
    expect(page.items.map((item) => item.id)).toEqual(['m1', 'm2', 'm3']);
    expect(page.before).toBeNull();
  });

  it('ignores a half-written last line', async () => {
    const file = await transcript([{ n: 1 }]);
    await fsp.appendFile(file, '{"n": 2');
    const page = await readJsonlPage(fs, file, null, readEntry);
    expect(page.items.map((item) => item.id)).toEqual(['m1']);
  });
});

describe('readJsonlDelta', () => {
  it('reads only the lines appended after the cursor and pairs results', async () => {
    const file = await transcript([{ n: 1 }, { call: 'call-1' }]);
    const first = await readJsonlPage(fs, file, null, readEntry);
    const after = parseCursor(first.after ?? undefined, 'b') ?? -1;
    await fsp.appendFile(
      file,
      [{ result: 'call-1' }, { call: 'call-2' }, { result: 'call-2' }, { n: 2 }]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n{"n": 3',
    );
    const size = (await fsp.stat(file)).size;
    const delta = await readJsonlDelta(fs, file, after, size, readEntry);
    expect(delta?.items.map((item) => [item.id, item.tool?.status])).toEqual([
      ['call-2', 'completed'],
      ['m2', undefined],
    ]);
    // The outcome of a call read earlier comes back on its own.
    expect(delta?.results).toEqual([
      { resultFor: 'call-1', output: 'listing', failed: false },
    ]);
    // The half-written line is read next time, once it is complete.
    await fsp.appendFile(file, '}\n');
    const next = await readJsonlDelta(
      fs,
      file,
      parseCursor(delta?.after ?? undefined, 'b') ?? -1,
      (await fsp.stat(file)).size,
      readEntry,
    );
    expect(next?.items.map((item) => item.id)).toEqual(['m3']);
  });

  it('reads nothing when the file did not grow, and gives up when it shrank or grew too much', async () => {
    const file = await transcript([{ n: 1 }]);
    const size = (await fsp.stat(file)).size;
    expect(await readJsonlDelta(fs, file, size, size, readEntry)).toMatchObject(
      { items: [], after: `b${size}` },
    );
    expect(
      await readJsonlDelta(fs, file, size + 10, size, readEntry),
    ).toBeNull();
    expect(
      await readJsonlDelta(fs, file, 0, MAX_DELTA_BYTES + 1, readEntry),
    ).toBeNull();
  });
});

describe('text helpers', () => {
  it('drops context the apps inject and keeps what was written', () => {
    expect(
      messageText([
        '# AGENTS.md instructions for C:/example',
        '<environment_context>synthetic</environment_context>',
        '  Hello  ',
        '<system-reminder>synthetic</system-reminder>',
        'Claude Channel Bridge has pending external-agent messages. Continue to a synchronous tool or stop boundary to receive them exactly once.',
        'Claude Channel Bridge has pending messages. Continue to a synchronous tool or stop boundary to receive their content and provenance exactly once.',
        'Second block',
      ]),
    ).toBe('Hello\n\nSecond block');
  });

  it('reads runs of empty lines as one paragraph break', () => {
    expect(messageText(['"Quoted."\n\n\n\n"\n\n  \n- Item'])).toBe(
      '"Quoted."\n\n"\n\n- Item',
    );
  });

  it('cuts a very long message', () => {
    const text = messageText(['y'.repeat(50_000)]);
    expect(text.length).toBe(40_001);
    expect(text.endsWith('…')).toBe(true);
  });

  it('strips emphasis from reasoning summaries', () => {
    expect(reasoningText(['**Checking the build**', '', 'Details'])).toBe(
      'Checking the build\nDetails',
    );
  });

  it('titles a call by its most telling argument and a command by its first real line', () => {
    expect(toolTitle({ command: 'npm test', description: 'Run tests' })).toBe(
      'Run tests',
    );
    expect(toolTitle({ file_path: 'C:/example/a.ts' })).toBe('C:/example/a.ts');
    expect(toolTitle({ other: 'value' })).toBe('value');
    expect(toolTitle("@'\nprint('synthetic')\n'@ | python -")).toBe(
      "print('synthetic')",
    );
  });
});

describe('editDiff', () => {
  it('marks replaced lines and keeps two shared lines on each side', () => {
    expect(
      editDiff({
        file_path: 'C:/example/a.ts',
        old_string: 'one\ntwo\nthree\nold\nfive\nsix\nseven',
        new_string: 'one\ntwo\nthree\nnew\nextra\nfive\nsix\nseven',
      }),
    ).toBe(' two\n three\n-old\n+new\n+extra\n five\n six');
  });

  it('separates several edits and shows a written file as added lines', () => {
    expect(
      editDiff({
        edits: [
          { old_string: 'a', new_string: 'b' },
          { old_string: 'c\n', new_string: '' },
        ],
      }),
    ).toBe('-a\n+b\n@@\n-c\n-');
    expect(editDiff({ file_path: 'C:/example/a.ts', content: 'x\ny' })).toBe(
      '+x\n+y',
    );
  });

  it('is empty for a call that edits no file', () => {
    expect(editDiff({ command: 'npm test' })).toBe('');
    expect(editDiff('text')).toBe('');
  });
});

describe('parseCursor', () => {
  it('reads only its own kind', () => {
    expect(parseCursor(undefined, 'b')).toBeNull();
    expect(parseCursor('b42', 'b')).toBe(42);
    expect(parseCursor('o42', 'b')).toBeNull();
    expect(() => parseCursor('b-1', 'b')).toThrow();
  });
});
