import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renamedTitle, titleProblem, type RenameRule } from '../shared/rename';
import { CentralRequestSchema, type CentralConfig } from './config';
import { renameChats } from './renameChats';
import { updateNativeMetadata } from './nativeRename';
import type { Chat } from '../types';

let config: CentralConfig;
const first = 'codex:60000000-0000-4000-8000-000000000001';
const second = 'claude:local_synthetic-rename';
const changes = [
  { key: first, before: 'First task', after: '#67890 – First task' },
  {
    key: second,
    before: '# 11111 – Second task',
    after: '#67890 – Second task',
  },
];
const request = {
  action: 'rename-chats' as const,
  requestId: '60000000-0000-4000-8000-000000000002',
  changes,
};
const chats: Chat[] = changes.map((row, index) => ({
  key: row.key,
  title: row.before,
  source: index === 0 ? 'codex' : 'claude',
  nativeId: row.key.split(':')[1]!,
  project: 'Invented project',
  status: 'idle',
  touchedAtMs: 1000,
  href: null,
}));

beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'central-rename-test-'));
  config = {
    dataDir: dir,
    orderRegisterDir: dir,
    codexHome: dir,
    claudeSessionRoots: [dir],
    claudeTranscriptRoot: dir,
    relations: [],
  };
});
afterEach(async () => {
  await rm(config.dataDir, { recursive: true, force: true });
});

it.each<[string, RenameRule, string]>([
  ['Task', { kind: 'add-prefix', value: '[Review] ' }, '[Review] Task'],
  [
    '[Review] Task',
    { kind: 'add-prefix', value: '[Review] ' },
    '[Review] Task',
  ],
  ['Task', { kind: 'add-suffix', value: ' – done' }, 'Task – done'],
  ['Task – done', { kind: 'add-suffix', value: ' – done' }, 'Task – done'],
  [
    'Old – Task',
    { kind: 'replace-prefix', find: 'Old – ', value: 'New – ' },
    'New – Task',
  ],
  [
    'Task – Old',
    { kind: 'replace-suffix', find: ' – Old', value: ' – New' },
    'Task – New',
  ],
  [
    'Task – Old',
    { kind: 'replace-prefix', find: 'Old', value: 'New' },
    'Task – Old',
  ],
  [
    'Old – Task',
    { kind: 'replace-suffix', find: 'Old', value: 'New' },
    'Old – Task',
  ],
  ['Old – Task', { kind: 'remove-prefix', find: 'Old – ' }, 'Task'],
  ['Task – Old', { kind: 'remove-suffix', find: ' – Old' }, 'Task'],
  [
    '[x] and [x]',
    { kind: 'replace-text', find: '[x]', value: '$&' },
    '$& and $&',
  ],
  ['Task', { kind: 'work-item', id: 67890 }, '#67890 – Task'],
  ['# 11111 – Task', { kind: 'work-item', id: 67890 }, '#67890 – Task'],
  ['#11111—Task', { kind: 'work-item', id: 67890 }, '#67890 – Task'],
  ['#11111 - #22222: Task', { kind: 'work-item', id: 67890 }, '#67890 – Task'],
  ['#11111 Task', { kind: 'work-item', id: 67890 }, '#67890 – Task'],
  [
    'Task #11111 – details',
    { kind: 'work-item', id: 67890 },
    '#67890 – Task #11111 – details',
  ],
  ['#123abc topic', { kind: 'work-item', id: 67890 }, '#67890 – #123abc topic'],
])('transforms %s by a literal structural rule', (title, rule, expected) => {
  expect(renamedTitle(title, rule)).toBe(expected);
});

it('rejects invalid names at the server boundary before dispatch', () => {
  for (const after of ['', '   ', 'a\nb', 'x'.repeat(201)]) {
    expect(titleProblem(after)).not.toBeNull();
    expect(
      CentralRequestSchema.safeParse({
        ...request,
        changes: [{ ...changes[0], after }],
      }).success,
    ).toBe(false);
  }
});

it('persists intent, changes only selected native ids, and never replays a request', async () => {
  const rename = vi.fn(async () => {
    expect(
      await readFile(
        path.join(config.dataDir, `rename-${request.requestId}.json`),
        'utf8',
      ),
    ).toContain('pending');
  });
  const result = await renameChats(config, request, chats, rename);
  expect(result.results.map((row) => row.status)).toEqual([
    'renamed',
    'renamed',
  ]);
  expect(rename.mock.calls.map((call) => call.length)).toHaveLength(2);
  expect(await renameChats(config, request, [], rename)).toEqual(result);
  expect(rename).toHaveBeenCalledTimes(2);
  await expect(
    renameChats(
      config,
      { ...request, changes: [{ ...changes[0]!, after: 'Different' }] },
      chats,
      rename,
    ),
  ).rejects.toThrow('reused');
});

it('reports conflicts, no-ops and partial native failures without retrying or reverting successful rows', async () => {
  const rename = vi
    .fn()
    .mockRejectedValueOnce(new Error('Synthetic lost acknowledgment'))
    .mockResolvedValue(undefined);
  const more = [
    ...changes,
    {
      key: 'gemini:60000000-0000-4000-8000-000000000003',
      before: 'Missing',
      after: 'New',
    },
    {
      key: 'codex:60000000-0000-4000-8000-000000000004',
      before: 'Stale',
      after: 'New',
    },
    {
      key: 'codex:60000000-0000-4000-8000-000000000005',
      before: 'Same',
      after: 'Same',
    },
  ];
  const current = [
    ...chats,
    { ...chats[0]!, key: more[3]!.key, title: 'Changed elsewhere' },
    { ...chats[0]!, key: more[4]!.key, title: 'Same' },
  ];
  const result = await renameChats(
    config,
    { ...request, changes: more },
    current,
    rename,
  );
  expect(result.results.map((row) => row.status)).toEqual([
    'indeterminate',
    'renamed',
    'conflict',
    'conflict',
    'unchanged',
  ]);
  expect(rename).toHaveBeenCalledTimes(2);
});

it('never retries an interrupted pending native write', async () => {
  await writeFile(
    path.join(config.dataDir, `rename-${request.requestId}.json`),
    JSON.stringify({
      requestId: request.requestId,
      results: changes.map((row) => ({ ...row, status: 'pending' })),
    }),
  );
  const rename = vi.fn();
  expect(
    (await renameChats(config, request, chats, rename)).results.every(
      (row) => row.status === 'indeterminate',
    ),
  ).toBe(true);
  expect(rename).not.toHaveBeenCalled();
});

it('updates native Claude/Gemini metadata without losing unknown fields and refuses another identity', async () => {
  const file = path.join(config.dataDir, 'synthetic-session.json');
  const original = {
    sessionId: 'invented-native-id',
    title: 'Before',
    messages: [{ role: 'user', content: 'Invented message' }],
    settings: { model: 'invented' },
  };
  await writeFile(file, JSON.stringify(original));
  await updateNativeMetadata(
    file,
    { field: 'title', id: original.sessionId },
    'Efter – åäö',
  );
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
    ...original,
    title: 'Efter – åäö',
  });
  await expect(
    updateNativeMetadata(
      file,
      { field: 'summary', id: 'other-native-id' },
      'Wrong',
    ),
  ).rejects.toThrow('identity');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
    ...original,
    title: 'Efter – åäö',
  });
});
