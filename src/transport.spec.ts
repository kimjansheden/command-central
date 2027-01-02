import { afterEach, expect, it, vi } from 'vitest';
import { ChildProcess } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  makeTempDir,
  removeTempDirs,
} from '../chat-core/main/sources/__fixtures__/tempDir';
import type { CentralConfig } from './config';
import {
  auditCentralMessage,
  deliverCentralMessage,
  refreshCentralReceipts,
  openCentralLink,
} from './transport';
import { DELIVERY_TIMEOUT_MS } from './daybreak';
import { Refused } from './refused';

afterEach(() => vi.unstubAllGlobals());
afterEach(removeTempDirs);

it.each(['spawn', 'error'])(
  'native navigation settles on launcher %s without waiting for application exit',
  async (event) => {
    const child = new ChildProcess();
    const unref = vi.spyOn(child, 'unref').mockImplementation(() => undefined);
    const launch = vi.fn(() => child);
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const result = openCentralLink(
      'codex://threads/10000000-0000-4000-8000-000000000001',
      launch,
    );
    expect(launch).toHaveBeenCalledWith(
      'rundll32.exe',
      [
        'url.dll,FileProtocolHandler',
        'codex://threads/10000000-0000-4000-8000-000000000001',
      ],
      { detached: true, windowsHide: true, stdio: 'ignore' },
    );
    if (event === 'spawn') {
      child.emit('spawn');
      await result;
      expect(unref).toHaveBeenCalledOnce();
    } else {
      child.emit('error', new Error('Synthetic launcher failure'));
      await expect(result).rejects.toThrow('Synthetic launcher failure');
    }
  },
);

const config: CentralConfig = {
  dataDir: '/synthetic',
  orderRegisterDir: '/synthetic',
  codexHome: '/synthetic',
  claudeSessionRoots: ['/synthetic'],
  claudeTranscriptRoot: '/synthetic',
  relations: [],
  bridgeRoot: '/synthetic/bridge',
  auditScript: '/synthetic/audit.mjs',
};

it('resolves the immutable recipient role and uses the existing sender contract with argv', async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(JSON.stringify({ role: 'Maintainer' }))
    .mockResolvedValueOnce(
      JSON.stringify({
        status: 'delivered',
        id: 'synthetic-id',
        unexpected: 'PRIVATE',
      }),
    );
  expect(
    await deliverCentralMessage(
      config,
      'synthetic-session',
      'Literal $(text) `text`',
      'local_10000000-0000-4000-8000-000000000001',
      run,
    ),
  ).toEqual({ status: 'delivered', id: 'synthetic-id' });
  expect(run.mock.calls[1]?.[0]).toEqual(
    expect.arrayContaining([
      '--desktop-session',
      'local_10000000-0000-4000-8000-000000000001',
      '--to-role',
      'Maintainer',
      '--from-role',
      'Commander-in-Chief',
      '--message',
      'Literal $(text) `text`',
    ]),
  );
});

it('gives the bridge longer than other commands to deliver a message', async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(JSON.stringify({ role: 'Assistant' }))
    .mockResolvedValueOnce(JSON.stringify({ status: 'sent' }));
  await deliverCentralMessage(
    config,
    'synthetic-thread',
    'Hello',
    undefined,
    run,
  );
  const [lookup, delivery] = run.mock.calls as [string[], number?][];
  expect(lookup?.[1]).toBeUndefined();
  expect(delivery?.[1]).toBe(DELIVERY_TIMEOUT_MS);
});

it("adds the turn's own options to the bridge call, and none by default", async () => {
  const argvFor = async (turnArguments?: string[]) => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ role: 'Assistant' }))
      .mockResolvedValueOnce(JSON.stringify({ status: 'sent' }));
    await deliverCentralMessage(
      config,
      'synthetic-thread',
      'Hello',
      undefined,
      run,
      undefined,
      turnArguments,
    );
    return (run.mock.calls[1] as [string[]])[0];
  };
  const plain = await argvFor();
  const extended = await argvFor(['--synthetic-option', 'value']);
  expect(extended[extended.indexOf('--synthetic-option') + 1]).toBe('value');
  expect(
    extended.filter((item) => !['--synthetic-option', 'value'].includes(item)),
  ).toEqual(plain);
});

it('refuses sending when the audit configuration is absent', async () => {
  const run = vi.fn();
  await expect(
    auditCentralMessage(
      { ...config, auditScript: undefined },
      'Synthetic text',
      run,
    ),
  ).rejects.toThrow('auditScript');
  expect(run).not.toHaveBeenCalled();
});

it('recognizes the idle Codex thread send acknowledgement', async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(JSON.stringify({ role: 'Assistant' }))
    .mockResolvedValueOnce(
      JSON.stringify({ status: 'sent', id: 'synthetic-receipt' }),
    );
  await expect(
    deliverCentralMessage(config, 'synthetic-thread', 'Hello', undefined, run),
  ).resolves.toEqual({ status: 'accepted', id: 'synthetic-receipt' });
});

it.each([
  [{ status: 'sent', daybreak: 'applied' }, { status: 'accepted' }],
  [
    { status: 'sent', daybreak: 'not-applied' },
    {
      status: 'accepted',
      note: 'Codex använde inte chattens Daybreak-val.',
    },
  ],
  [
    { status: 'sent', daybreak: 'unconfirmed' },
    {
      status: 'accepted',
      note: 'Det gick inte att bekräfta att Codex använde chattens Daybreak-val.',
    },
  ],
  [
    { status: 'undeliverable', reason: 'chat-running' },
    {
      status: 'blocked',
      reason: 'Chatten arbetar. Ändra Daybreak när den är klar med sin omgång.',
    },
  ],
  [
    { status: 'undeliverable', reason: 'daybreak-not-set' },
    {
      status: 'blocked',
      reason: 'Codex tog inte emot Daybreak-valet för chatten.',
    },
  ],
  [
    { status: 'undeliverable', reason: 'synthetic other cause' },
    { status: 'undeliverable' },
  ],
])('explains the bridge result %j to the operator', async (result, outcome) => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(JSON.stringify({ role: 'Maintainer' }))
    .mockResolvedValueOnce(JSON.stringify(result));
  expect(
    await deliverCentralMessage(
      config,
      'synthetic-target',
      'Synthetic message',
      undefined,
      run,
    ),
  ).toEqual(outcome);
});

it('advances only pending bridge receipts and preserves delivered outcomes', async () => {
  const run = vi
    .fn()
    .mockResolvedValue(
      JSON.stringify([{ id: 'pending-id', status: 'delivered' }]),
    );
  const receipts = [
    {
      requestId: '30000000-0000-4000-8000-000000000001',
      results: [
        { key: 'synthetic', status: 'pending' as const, id: 'pending-id' },
        {
          key: 'already-delivered',
          status: 'delivered' as const,
          id: 'other-id',
        },
      ],
    },
  ];
  const result = await refreshCentralReceipts(config, receipts, run);
  expect(result[0]?.results.map((item) => item.status)).toEqual([
    'delivered',
    'delivered',
  ]);
});

it('settles in-flight and legacy Codex receipts from native evidence for their exact recipient', async () => {
  const codexHome = await makeTempDir();
  const threadId = '50000000-0000-4000-8000-000000000031';
  const messageId = '50000000-0000-4000-8000-000000000032';
  const otherThread = '50000000-0000-4000-8000-000000000033';
  const db = new DatabaseSync(path.join(codexHome, 'thread_history_1.sqlite'));
  try {
    db.exec(
      'CREATE TABLE thread_items (thread_id TEXT, item_type TEXT, item_json TEXT)',
    );
    db.prepare('INSERT INTO thread_items VALUES (?, ?, ?)').run(
      threadId,
      'steeringUserMessage',
      JSON.stringify({
        content: [
          {
            type: 'text',
            text: `[bridge message ${messageId}] From: Commander-in-Chief (command-central.operator) → To: Assistant\nSynthetic reply`,
          },
        ],
      }),
    );
  } finally {
    db.close();
  }
  const result = await refreshCentralReceipts(
    { ...config, codexHome },
    [
      {
        requestId: '50000000-0000-4000-8000-000000000034',
        results: [
          { key: `codex:${threadId}`, status: 'accepted', id: messageId },
          { key: `codex:${threadId}`, status: 'pending', id: messageId },
          { key: `codex:${threadId}`, status: 'sending', id: messageId },
          { key: `codex:${otherThread}`, status: 'accepted', id: messageId },
        ],
      },
    ],
    vi.fn(),
  );
  expect(result[0]?.results.map((item) => item.status)).toEqual([
    'delivered',
    'delivered',
    'delivered',
    'accepted',
  ]);
});

it('names the passages for which the audit stopped a message', async () => {
  const stopped = (stderr: string) =>
    auditCentralMessage(config, 'Synthetic draft', () =>
      Promise.reject(Object.assign(new Error('exit'), { code: 2, stderr })),
    );
  await expect(
    stopped(
      'FAIL for audience="Synthetic":\n' +
        '  line 1 [first-rule] "first" in "the first passage"\n    Fix: advice\n' +
        '  line 2 [second-rule] "second passage"\n    Fix: advice\n' +
        '  line 3 [third-rule] "a \\"third\\" passage"\n    Fix: advice\n',
    ),
  ).rejects.toEqual(
    new Refused(
      'Granskningen stoppade meddelandet för "first", "second passage", "a \\"third\\" passage". Skriv om det och försök igen. Inget skickades.',
    ),
  );
  await expect(stopped('')).rejects.toThrow(
    'Granskningen stoppade meddelandet. Skriv om det och försök igen.',
  );
});

it('audits the exact body and removes it even when the checker fails', async () => {
  const message = 'Synthetic draft';
  const run = vi.fn(async (argv: string[]) => {
    expect(await readFile(argv[2]!, 'utf8')).toBe(message);
    throw new Error('synthetic checker failure');
  });
  await expect(auditCentralMessage(config, message, run)).rejects.toThrow(
    'Granskningen av meddelandet kunde inte köras. Inget skickades.',
  );
  await expect(access(run.mock.calls[0]![0][2]!)).rejects.toMatchObject({
    code: 'ENOENT',
  });
});
