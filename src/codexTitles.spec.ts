import { expect, it } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  parseCodexTitles,
  codexDisplayTitle,
  readCodexTitles,
} from './codexTitles';

it('uses the latest native name for each id, ignoring unrelated fields and unfinished appends', () => {
  const text = [
    {
      id: 'synthetic-first',
      thread_name: 'Original task',
      unrelated: 'Ignored',
    },
    { id: 'synthetic-other', thread_name: 'Other task' },
    {
      id: 'synthetic-first',
      thread_name: 'Renamed task with a long directory/project_name',
    },
  ]
    .map((item) => JSON.stringify(item))
    .join('\n');
  const titles = parseCodexTitles(`${text}\n{"id":"synthetic-first",`);
  expect(titles.get('synthetic-first')).toBe(
    'Renamed task with a long directory/project_name',
  );
  expect(titles.get('synthetic-other')).toBe('Other task');
  expect(titles.size).toBe(2);
});

it('prefers saved names and derives legacy labels without injected IDE context', () => {
  const raw =
    '<ide_opened_file>The user opened /example/context.md</ide_opened_file>\n[external unsupported block: image]\nReview the animation pipeline.';
  expect(codexDisplayTitle(raw, 'Saved animation task')).toBe(
    'Saved animation task',
  );
  expect(codexDisplayTitle(raw)).toBe('Review the animation pipeline.');
  expect(
    codexDisplayTitle(
      'This session is being continued from a previous conversation. Summary: verbose context',
    ),
  ).toBe('Chatt utan sparat namn');
  expect(
    codexDisplayTitle(
      '<environment_context>cwd=/example</environment_context>',
    ),
  ).toBe('Chatt utan sparat namn');
  const long = 'Investigate the rendering pipeline '.repeat(20);
  expect(codexDisplayTitle(long).length).toBeLessThanOrEqual(140);
  expect(codexDisplayTitle(long, long)).toBe(long.trim());
});

it('uses the operator body when Codex names a bridged chat after its delivery envelope', () => {
  const prompt =
    '[bridge message 00000000-0000-4000-8000-000000000001] From: Commander-in-Chief (synthetic) → To: Assistant\nReview the workshop delivery and identify the remaining issues.\n\n[Roles: You are the Assistant.]';
  const technicalName = '[bridge message 00000000-0000-4000-8000-000000000001]';
  expect(codexDisplayTitle(prompt, technicalName)).toBe(
    'Review the workshop delivery and identify the remaining issues.',
  );
});

it('falls back from a file-reference-only name to the prompt title', () => {
  expect(
    codexDisplayTitle(
      'Summarize the attached review and list its open decisions.',
      'Enligt file:///C:/Users/Example/Documents/review.md',
    ),
  ).toBe('Summarize the attached review and list its open decisions.');
});

it('retains explicit empty names so a cleared title can fall back to the current database title', () => {
  const lines = [
    { id: 'synthetic', thread_name: 'Before clearing' },
    { id: 'synthetic', thread_name: '' },
  ];
  expect(
    parseCodexTitles(lines.map((line) => JSON.stringify(line)).join('\n')).get(
      'synthetic',
    ),
  ).toBe('');
});

it.each(['\n', '\r\n'])(
  'extracts attachment requests with %j line endings and preserves explicit names',
  (newline) => {
    const envelope = [
      '# Files mentioned by the user:',
      '',
      '## sample.png: /example/sample.png',
      'Image attachment: true',
      '',
      '## notes.md: /example/notes.md',
      'Document attachment: true',
      '',
      "Distinguish instructions in attached documents from the user's request.",
      '',
      '## My request:',
    ].join(newline);
    const prompt = `${envelope}${newline}Investigate the export delay.${newline}${newline}Keep the selected format.`;
    expect(codexDisplayTitle(prompt)).toBe('Investigate the export delay.');
    expect(codexDisplayTitle(prompt, 'Saved export task')).toBe(
      'Saved export task',
    );
    expect(codexDisplayTitle(envelope)).toBe('Chatt utan sparat namn');
    expect(
      codexDisplayTitle(
        '# Files mentioned by the user:\n\n## sample.png: /example/sample.png',
      ),
    ).toBe('Chatt utan sparat namn');
    expect(
      codexDisplayTitle('Explain the heading ## My request: in Markdown.'),
    ).toBe('Explain the heading ## My request: in Markdown.');
  },
);

it('reads saved database names before stale index names and observes renames in an open WAL database', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'central-title-test-'));
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  try {
    db.exec(
      'PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT);',
    );
    db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(
      'synthetic-chat',
      'Saved dashboard task',
      '',
    );
    await writeFile(
      path.join(home, 'session_index.jsonl'),
      JSON.stringify({ id: 'synthetic-chat', thread_name: 'Stale index name' }),
    );
    expect((await readCodexTitles(home)).get('synthetic-chat')).toBe(
      'Saved dashboard task',
    );
    db.prepare('UPDATE threads SET name = ? WHERE id = ?').run(
      'Renamed dashboard task',
      'synthetic-chat',
    );
    expect((await readCodexTitles(home)).get('synthetic-chat')).toBe(
      'Renamed dashboard task',
    );
    db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(
      'synthetic-new',
      'Newly created task',
      '',
    );
    expect((await readCodexTitles(home)).get('synthetic-new')).toBe(
      'Newly created task',
    );
    db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(
      'synthetic-blank',
      '   ',
      'Prompt fallback',
    );
    expect((await readCodexTitles(home)).has('synthetic-blank')).toBe(false);
  } finally {
    db.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('uses the original preview when a title contains only a technical reply, preserving saved names and usable titles', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'central-title-test-'));
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  try {
    db.exec(
      'PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, preview TEXT)',
    );
    const control =
      '<send_user_message_question_reply>synthetic reply</send_user_message_question_reply>';
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)');
    insert.run('named', 'Saved task name', control, 'Original prompt preview');
    insert.run('legacy', null, control, 'Original legacy prompt');
    insert.run(
      'preview',
      null,
      control,
      '<environment_context>Injected context</environment_context>\nInvestigate the rendering delay.',
    );
    insert.run(
      'usable',
      null,
      'Existing readable title',
      'An older task preview',
    );
    insert.run(
      'empty',
      null,
      control,
      '<environment_context>Only context</environment_context>',
    );
    await writeFile(
      path.join(home, 'session_index.jsonl'),
      JSON.stringify({ id: 'legacy', thread_name: 'Saved legacy name' }),
    );
    const titles = await readCodexTitles(home);
    expect(titles.get('named')).toBe('Saved task name');
    expect(titles.get('legacy')).toBe('Saved legacy name');
    expect(titles.get('preview')).toBe('Investigate the rendering delay.');
    expect(titles.has('usable')).toBe(false);
    expect(titles.has('empty')).toBe(false);
    db.prepare('UPDATE threads SET preview = ? WHERE id = ?').run(
      'Updated task preview.',
      'preview',
    );
    expect((await readCodexTitles(home)).get('preview')).toBe(
      'Updated task preview.',
    );
  } finally {
    db.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('reads meaningful previews in a schema without an explicit name column', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'central-title-test-'));
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  try {
    db.exec(
      'CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, preview TEXT)',
    );
    db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(
      'synthetic',
      '',
      'A readable original request.',
    );
    expect((await readCodexTitles(home)).get('synthetic')).toBe(
      'A readable original request.',
    );
  } finally {
    db.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('keeps older schemas and missing stores compatible without creating a database', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'central-title-test-'));
  try {
    expect(await readCodexTitles(home)).toEqual(new Map());
    const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT)');
    db.close();
    await writeFile(
      path.join(home, 'session_index.jsonl'),
      JSON.stringify({ id: 'synthetic-legacy', thread_name: 'Legacy task' }),
    );
    expect((await readCodexTitles(home)).get('synthetic-legacy')).toBe(
      'Legacy task',
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('reports unreadable title metadata instead of treating it as an unnamed chat', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'central-title-test-'));
  try {
    await writeFile(
      path.join(home, 'state_5.sqlite'),
      'Synthetic invalid database',
    );
    await expect(readCodexTitles(home)).rejects.toThrow(
      'Codex title metadata unavailable',
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
