import { syntheticChat } from './testFixtures';
import { expect, it } from 'vitest';
import type {
  ChatKey,
  SourceReadResult,
} from '../chat-core/shared/contracts.ts';
import { mergeSnapshot } from '../shared/view';
import { centralLabel, centralSnapshot, relatedChatGroups } from './model';

// All ids, paths, timestamps and credential-shaped strings in these fixtures are invented.
const key = (id: string) => `codex:${id}` as ChatKey;
const first = key('10000000-0000-4000-8000-000000000001');
const second = key('10000000-0000-4000-8000-000000000002');
const missing = key('10000000-0000-4000-8000-000000000003');

it('publishes the Claude bridge id without replacing its Desktop navigation identity', () => {
  const cliSessionId = '60000000-0000-4000-8000-000000000002';
  const result: SourceReadResult = {
    ok: true,
    source: 'claude',
    readAtMs: 30,
    codexProjects: [],
    chats: [
      {
        ...syntheticChat(),
        key: 'claude:local_synthetic' as ChatKey,
        source: 'claude',
        nativeId: 'local_synthetic',
        cliSessionId,
      },
    ],
  };
  expect(centralSnapshot([result], [], 30).chats[0]).toMatchObject({
    nativeId: 'local_synthetic',
    cliSessionId,
    href: 'claude://code/continue?session=local_synthetic',
  });
});

it('preserves names, paths, URLs, identifiers and literal metadata without masking', () => {
  expect(
    centralLabel(
      'token=synthetic-secret https://example.invalid/private\nstatus',
    ),
  ).toBe('token=synthetic-secret https://example.invalid/private status');
  expect(centralLabel('x'.repeat(40))).toBe('x'.repeat(40));
  expect(
    centralLabel('C:/Example/project-with-a-long-directory-name/work'),
  ).toBe('C:/Example/project-with-a-long-directory-name/work');
  expect(centralLabel('word '.repeat(50))).toBe('word '.repeat(50).trim());
});

it('groups explicit relationships transitively, independent of edge order, with missing ancestors and cycles', () => {
  const edges = [
    { parent: first, child: missing },
    { parent: missing, child: second },
    { parent: second, child: first },
  ];
  const visible = new Set([first, second]);
  const expected = [
    {
      id: `related:${first}`,
      name: 'Relaterade chattar',
      chatKeys: [first, second],
    },
  ];
  expect(relatedChatGroups(edges, visible)).toEqual(expected);
  expect(relatedChatGroups(edges.reverse(), visible)).toEqual(expected);
  expect(relatedChatGroups(edges, new Set([first]))).toEqual([]);
});

it('never includes source exceptions, raw signals or unknown fields in the display DTO', () => {
  const success: SourceReadResult = {
    ok: true,
    source: 'codex',
    readAtMs: 30,
    chats: [syntheticChat()],
    codexProjects: [],
  };
  const failure: SourceReadResult = {
    ok: false,
    source: 'claude',
    attemptedAtMs: 30,
    error: 'PRIVATE synthetic exception',
  };
  const snapshot = centralSnapshot([success, failure], [], 30);
  const json = JSON.stringify(snapshot);
  expect(json).not.toContain('PRIVATE');
  expect(json).not.toContain('signals');
  expect(snapshot.sources[1]).toEqual({
    source: 'claude',
    ok: false,
    readAtMs: null,
  });
  expect(snapshot.chats[0]?.href).toBe(`codex://threads/${first.slice(6)}`);
});

it('keeps Codex projects with the Codex chats while Codex cannot be read', () => {
  const read = (ok: boolean, name: string) => ({
    ...centralSnapshot(
      [
        ok
          ? {
              ok,
              source: 'codex',
              readAtMs: 30,
              chats: [syntheticChat()],
              codexProjects: [],
            }
          : { ok, source: 'codex', attemptedAtMs: 30, error: 'Synthetic' },
      ],
      [],
      30,
    ),
    receipts: [],
    projects: [{ name, folder: `c:/work/${name}` }],
  });
  const good = read(true, 'before');
  const failed = mergeSnapshot(good, read(false, 'after'));
  expect(failed.chats).toHaveLength(1);
  expect(failed.projects).toEqual(good.projects);
  expect(mergeSnapshot(good, read(true, 'after')).projects).toEqual([
    { name: 'after', folder: 'c:/work/after' },
  ]);
});
