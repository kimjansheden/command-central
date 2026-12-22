import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createNodeReadOnlyFs } from '../fs';
import { SpyFs } from '../__fixtures__/spyFs';
import { makeTempDir, removeTempDirs } from '../__fixtures__/tempDir';
import {
  claudeTranscriptEntries,
  readClaudeConversation,
} from './transcriptPage';
import { encodeProjectDir } from './transcriptTail';

afterEach(removeTempDirs);

const DESKTOP_ID = 'local_synthetic-reader';
const CLI_ID = 'cli-synthetic-reader';
const AT = '2026-01-02T03:04:05.000Z';

function entry(type: string, content: unknown, extra = {}): unknown {
  return {
    type,
    uuid: `${type}-${JSON.stringify(content).length}`,
    timestamp: AT,
    message: { role: type, content },
    ...extra,
  };
}

describe('claudeTranscriptEntries', () => {
  it('reads prompts, replies, written thinking and tool calls in block order', () => {
    expect(claudeTranscriptEntries(entry('user', 'Hello'), 0)).toMatchObject([
      { kind: 'user', text: 'Hello', atMs: Date.parse(AT) },
    ]);
    expect(
      claudeTranscriptEntries(
        entry('assistant', [
          { type: 'thinking', thinking: '' },
          { type: 'thinking', thinking: 'Weighing options' },
          { type: 'text', text: 'Answer' },
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Bash',
            input: { command: 'npm test', description: 'Run tests' },
          },
        ]),
        0,
      ),
    ).toMatchObject([
      { kind: 'reasoning', text: 'Weighing options' },
      { kind: 'assistant', text: 'Answer' },
      {
        id: 'toolu_1',
        kind: 'tool',
        text: 'Run tests',
        tool: { name: 'Bash', status: null, output: '' },
      },
    ]);
  });

  it('reads thinking the app shows as updates as the agent’s messages', () => {
    expect(
      claudeTranscriptEntries(
        entry(
          'assistant',
          [
            { type: 'thinking', thinking: '' },
            { type: 'thinking', thinking: 'Synthetic progress update.' },
          ],
          { thinkingDisplay: 'updates' },
        ),
        0,
      ),
    ).toMatchObject([
      { kind: 'assistant', text: 'Synthetic progress update.' },
    ]);
  });

  it('reads a prompt typed during a turn, but not a task notification', () => {
    const queued = (commandMode: string, kind: string, prompt: unknown) => ({
      type: 'attachment',
      uuid: `queued-${commandMode}`,
      timestamp: AT,
      attachment: {
        type: 'queued_command',
        commandMode,
        origin: { kind },
        prompt,
      },
    });
    expect(
      claudeTranscriptEntries(
        queued('prompt', 'human', [
          { type: 'image', source: { type: 'base64', data: 'AAAA' } },
          { type: 'text', text: 'Synthetic follow-up' },
        ]),
        0,
      ),
    ).toMatchObject([{ kind: 'user', text: 'Synthetic follow-up' }]);
    expect(
      claudeTranscriptEntries(
        queued('task-notification', 'task-notification', '<task-notification>'),
        0,
      ),
    ).toEqual([]);
  });

  it('reads a tool result as the outcome of its call', () => {
    expect(
      claudeTranscriptEntries(
        entry('user', [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content: [{ type: 'text', text: 'failed' }],
            is_error: true,
          },
        ]),
        0,
      ),
    ).toEqual([{ resultFor: 'toolu_1', output: 'failed', failed: true }]);
  });

  it('skips meta, sidechain, injected and system entries', () => {
    for (const skipped of [
      entry('user', 'Skill text', { isMeta: true }),
      entry('assistant', [{ type: 'text', text: 'side' }], {
        isSidechain: true,
      }),
      entry('user', '<system-reminder>synthetic</system-reminder>'),
      { type: 'system', subtype: 'stop_hook_summary' },
    ])
      expect(claudeTranscriptEntries(skipped, 0)).toEqual([]);
  });

  // Synthetic bridge envelopes in the format the bridge delivers.
  const bridged = (sender: string, body: string) =>
    `[bridge message 00000000-0000-4000-8000-000000000001] From: ${sender} (synthetic.address) → To: Assistant\n${body}\n\n[Roles: You are the Assistant.]\n\n[Bridge boundary: synthetic.]`;

  it("shows the operator's bridge messages that a hook delivered, without their envelope", () => {
    const attachment = (content: unknown) => ({
      type: 'attachment',
      uuid: 'hook-1',
      timestamp: AT,
      attachment: { type: 'hook_additional_context', content },
    });
    expect(
      claudeTranscriptEntries(
        attachment([
          bridged('Commander-in-Chief', 'First line\n\nSecond paragraph'),
          bridged('Synthetic agent', 'Not the operator'),
          'sandbox note',
        ]),
        0,
      ),
    ).toEqual([
      {
        id: 'hook-1',
        author: 'unknown',
        kind: 'user',
        text: 'First line\n\nSecond paragraph',
        atMs: Date.parse(AT),
      },
    ]);
    for (const other of [
      attachment(['sandbox note']),
      // The wake prompt already shows this body.
      attachment([
        bridged(
          'Commander-in-Chief',
          '(message text shown in the prompt above)',
        ),
      ]),
      {
        type: 'attachment',
        uuid: 'hook-2',
        attachment: {
          type: 'hook_system_message',
          content: bridged('Commander-in-Chief', 'Duplicate notice'),
        },
      },
    ])
      expect(claudeTranscriptEntries(other, 0)).toEqual([]);
  });

  it("shows a prompt that carries the operator's bridge message as its body alone", () => {
    expect(
      claudeTranscriptEntries(
        entry('user', bridged('Commander-in-Chief', 'Resume this')),
        0,
      ),
    ).toMatchObject([{ kind: 'user', text: 'Resume this' }]);
    // A wake prompt carries the header and body without the role notes.
    expect(
      claudeTranscriptEntries(
        entry(
          'user',
          '[bridge message 00000000-0000-4000-8000-000000000002] From: Commander-in-Chief (synthetic.address) → To: Assistant\nWake text\n',
        ),
        0,
      ),
    ).toMatchObject([{ kind: 'user', text: 'Wake text' }]);
    const fromAgent = bridged('Synthetic agent', 'Agent note');
    expect(claudeTranscriptEntries(entry('user', fromAgent), 0)).toMatchObject([
      { kind: 'user', text: fromAgent },
    ]);
  });

  // The shape Claude Desktop records when the bridge's FileChanged hook wakes an idle chat:
  // the wake text inside a task notification, then hook context with only a placeholder body.
  const desktopWake = (wakeText: string, command = 'FileChanged') =>
    entry(
      'user',
      `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "${command}": ${wakeText}\n</system-reminder>`,
      { origin: { kind: 'task-notification', producer: 'session-task' } },
    );
  const wakeHeader = (sender: string) =>
    `[bridge message 00000000-0000-4000-8000-000000000003] From: ${sender} (synthetic.address) → To: Assistant\n`;

  it("shows the operator's message from a Desktop wake notification exactly once", () => {
    const body = 'Synthetic order\n\nAttached files:\n- C:\\Example\\a.jpg';
    const placeholderHook = {
      type: 'attachment',
      uuid: 'hook-wake',
      timestamp: AT,
      attachment: {
        type: 'hook_additional_context',
        content: [
          `${wakeHeader('Commander-in-Chief')}(message text shown in the prompt above)\n\n[Roles: synthetic.]`,
        ],
      },
    };
    const shown = [
      desktopWake(`${wakeHeader('Commander-in-Chief')}${body}\n`),
      placeholderHook,
    ].flatMap((line, offset) => claudeTranscriptEntries(line, offset));
    expect(shown).toMatchObject([{ kind: 'user', text: body }]);
  });

  it('keeps other task notifications and agent wakes hidden', () => {
    for (const line of [
      desktopWake(`${wakeHeader('Synthetic agent')}Agent note\n`),
      desktopWake(`${wakeHeader('Commander-in-Chief')}Order\n`, 'Other'),
      entry(
        'user',
        '<task-notification>\n<summary>Background task finished</summary>\n</task-notification>',
      ),
    ])
      expect(claudeTranscriptEntries(line, 0)).toEqual([]);
  });
});

describe('readClaudeConversation', () => {
  async function fixture(lines: readonly unknown[]) {
    const dir = await makeTempDir();
    const sessionRoot = path.join(dir, 'sessions');
    const cwd = 'C:\\Example\\project';
    await fsp.mkdir(path.join(sessionRoot, 'account', 'org'), {
      recursive: true,
    });
    await fsp.writeFile(
      path.join(sessionRoot, 'account', 'org', `${DESKTOP_ID}.json`),
      JSON.stringify({ sessionId: DESKTOP_ID, cliSessionId: CLI_ID, cwd }),
    );
    const transcriptRoot = path.join(dir, 'projects');
    const transcript = path.join(
      transcriptRoot,
      encodeProjectDir(cwd),
      `${CLI_ID}.jsonl`,
    );
    await fsp.mkdir(path.dirname(transcript), { recursive: true });
    await fsp.writeFile(
      transcript,
      lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
    );
    const { mtimeMs } = await fsp.stat(transcript);
    return { dir, sessionRoot, transcriptRoot, transcript, mtimeMs };
  }

  const calling = [
    entry('user', 'First question'),
    entry('assistant', [
      {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'Read',
        input: { file_path: 'a.ts' },
      },
    ]),
    entry('user', [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'contents' },
    ]),
    entry(
      'assistant',
      [
        {
          type: 'tool_use',
          id: 'toolu_2',
          name: 'Bash',
          input: { command: 'ls' },
        },
      ],
      {
        message: {
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_2',
              name: 'Bash',
              input: { command: 'ls' },
            },
          ],
        },
      },
    ),
  ];

  it("pages the transcript with each call's result and reports a running turn", async () => {
    const { sessionRoot, transcriptRoot, transcript, mtimeMs } =
      await fixture(calling);
    const spy = new SpyFs(createNodeReadOnlyFs());
    const page = await readClaudeConversation(
      { fs: spy, sessionRoots: [sessionRoot], transcriptRoot, nowMs: mtimeMs },
      DESKTOP_ID,
      {},
    );
    expect(
      page.items.map((item) => [item.kind, item.text, item.tool?.status]),
    ).toEqual([
      ['user', 'First question', undefined],
      ['tool', 'a.ts', 'completed'],
      ['tool', 'ls', null],
    ]);
    expect(page.items[1]?.tool?.output).toBe('contents');
    expect(page.before).toBeNull();
    expect(page.running).toBe(true);
    // Only the session file is read whole; the transcript is read in chunks.
    expect(
      spy.calls.filter((call) => call.op === 'readText').map((c) => c.path),
    ).toEqual([path.join(sessionRoot, 'account', 'org', `${DESKTOP_ID}.json`)]);
    expect(spy.calls).toContainEqual({
      op: 'readChunkBefore',
      path: transcript,
    });
  });

  it('reports a finished turn and leaves the running state off older pages', async () => {
    const { sessionRoot, transcriptRoot, mtimeMs } = await fixture([
      entry('user', 'Question'),
      {
        ...(entry('assistant', [{ type: 'text', text: 'Done' }]) as object),
        message: {
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Done' }],
        },
      },
    ]);
    const deps = {
      fs: createNodeReadOnlyFs(),
      sessionRoots: [sessionRoot],
      transcriptRoot,
      nowMs: mtimeMs,
    };
    expect((await readClaudeConversation(deps, DESKTOP_ID, {})).running).toBe(
      false,
    );
    expect(
      (await readClaudeConversation(deps, DESKTOP_ID, { before: 'b10' }))
        .running,
    ).toBeNull();
  });

  it('reads only the appended lines and their turn state after a change cursor', async () => {
    const { sessionRoot, transcriptRoot, transcript, mtimeMs } =
      await fixture(calling);
    const deps = (nowMs: number) => ({
      fs: createNodeReadOnlyFs(),
      sessionRoots: [sessionRoot],
      transcriptRoot,
      nowMs,
    });
    const first = await readClaudeConversation(deps(mtimeMs), DESKTOP_ID, {});
    const unchanged = await readClaudeConversation(deps(mtimeMs), DESKTOP_ID, {
      after: first.after ?? '',
    });
    expect(unchanged).toMatchObject({
      items: [],
      results: [],
      after: first.after,
      running: null,
      delta: true,
    });
    await fsp.appendFile(
      transcript,
      [
        entry('user', [
          { type: 'tool_result', tool_use_id: 'toolu_2', content: 'a.ts' },
        ]),
        {
          ...(entry('assistant', [
            { type: 'text', text: 'Finished' },
          ]) as object),
          message: {
            role: 'assistant',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'Finished' }],
          },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    const { mtimeMs: later } = await fsp.stat(transcript);
    const changes = await readClaudeConversation(deps(later), DESKTOP_ID, {
      after: first.after ?? '',
    });
    expect(changes).toMatchObject({
      items: [{ kind: 'assistant', text: 'Finished' }],
      results: [{ resultFor: 'toolu_2', output: 'a.ts', failed: false }],
      running: false,
      delta: true,
    });
    // A transcript silent past the freshness window is no longer running.
    const stale = await readClaudeConversation(
      deps(later + 60 * 60_000),
      DESKTOP_ID,
      { after: changes.after ?? '' },
    );
    expect(stale.running).toBe(false);
  });

  it('refuses an id that is not a Desktop id and reports a missing chat', async () => {
    const { sessionRoot, transcriptRoot } = await fixture(calling);
    const deps = {
      fs: createNodeReadOnlyFs(),
      sessionRoots: [sessionRoot],
      transcriptRoot,
      nowMs: 0,
    };
    await expect(readClaudeConversation(deps, '../escape', {})).rejects.toThrow(
      'Invalid Claude id',
    );
    await expect(
      readClaudeConversation(deps, 'local_missing', {}),
    ).rejects.toThrow('Claude session not found');
  });
});
