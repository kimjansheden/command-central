import { expect, test } from 'claude-code/testing';
import type { Snapshot } from '../types';

// Entirely synthetic: no account identifiers, titles or messages come from a live chat.
const chatKey = 'codex:10000000-0000-4000-8000-000000000001';
const snapshot: Snapshot = {
  readAtMs: 1000,
  chats: [
    {
      key: chatKey,
      source: 'codex',
      nativeId: chatKey.slice(6),
      title: 'Synthetic task',
      project: 'Example project',
      status: 'idle',
      touchedAtMs: 1000,
      href: 'codex://threads/10000000-0000-4000-8000-000000000001',
    },
  ],
  groups: [],
  receipts: [],
  sources: [{ source: 'codex', ok: true, readAtMs: 1000 }],
};
const options = {
  repoRoot: '/synthetic/repo',
  configFile: '/synthetic/config.json',
  node: 'node',
};

for (const surface of ['desktop', 'terminal'] as const) {
  test(
    `reading and typing never send; only the Send press does (${surface})`,
    { options },
    async ($, on) => {
      const actions: string[] = [];
      on('process.run', (_, event) => {
        const request = JSON.parse(event.init?.stdin ?? '{}') as {
          action: string;
        };
        actions.push(request.action);
        return {
          value: {
            exitCode: 0,
            stdout: JSON.stringify(
              request.action === 'snapshot'
                ? snapshot
                : {
                    requestId: '20000000-0000-4000-8000-000000000001',
                    results: [{ key: chatKey, status: 'pending' }],
                  },
            ),
            stderr: '',
            isStdoutTruncated: false,
            isStderrTruncated: false,
          },
        };
      });
      on('ui.open', () => ({ value: { isPlaced: true } }));
      await $.command.run({
        command: 'command-central',
        args: '',
        origin: { kind: 'composer' },
        presentation: { isFullscreen: true, columns: 80 },
      });
      const panel = await $.ui.mount({
        plugin: 'command-central',
        component: 'Pane',
        requestId: 'command-central',
        surface,
        props: {
          title: 'Command Central',
          isFocused: true,
          bodyColumns: 80,
          placement: 'dock',
          scroll: { offset: 0, bodyRows: 40 },
          view: {},
        },
      });
      expect(
        (await panel.find({ type: 'Text', text: /Synthetic task/ }))?.text,
      ).toContain('Synthetic task');
      await panel.press({ key: `select:${chatKey}` });
      await panel.input({
        key: 'message',
        text: 'Synthetic instruction',
        kind: 'change',
      });
      await panel.input({
        key: 'message',
        text: 'Synthetic instruction',
        kind: 'submit',
      });
      await panel.press({ key: 'refresh' });
      expect(actions.every((action) => action === 'snapshot')).toBe(true);
      await panel.press({ key: 'send' });
      expect(actions.filter((action) => action === 'send').length).toBe(1);
      await panel.unmount();
    },
  );
}

test(
  'a failed source keeps its last rows with an explicit warning',
  { options },
  async ($, on) => {
    let failed = false;
    on('process.run', () => ({
      value: {
        exitCode: 0,
        stdout: JSON.stringify(
          failed
            ? {
                ...snapshot,
                chats: [],
                sources: [{ source: 'codex', ok: false, readAtMs: null }],
              }
            : snapshot,
        ),
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }));
    on('ui.open', () => ({ value: { isPlaced: true } }));
    await $.command.run({
      command: 'command-central',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 80 },
    });
    const panel = await $.ui.mount({
      plugin: 'command-central',
      component: 'Pane',
      requestId: 'command-central',
      surface: 'desktop',
      props: {
        title: 'Command Central',
        isFocused: true,
        bodyColumns: 80,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 40 },
        view: {},
      },
    });
    failed = true;
    await panel.press({ key: 'refresh' });
    expect(
      (await panel.find({ type: 'Text', text: /OLÄSBAR/ }))?.text,
    ).toContain('OLÄSBAR');
    expect(
      (await panel.find({ type: 'Text', text: /Synthetic task/ }))?.text,
    ).toContain('Synthetic task');
    expect(
      await panel.find({ type: 'Button', key: `open:${chatKey}` }),
    ).toBeUndefined();
    await panel.unmount();
  },
);

test(
  'a personal group sends the exact selected members across projects',
  { options },
  async ($, on) => {
    const otherKey = 'claude:local_synthetic_second';
    let data: Snapshot = {
      ...snapshot,
      groups: [],
      chats: [
        ...snapshot.chats,
        {
          key: otherKey,
          source: 'claude',
          nativeId: 'local_synthetic_second',
          title: 'Synthetic second task',
          project: 'Other project',
          status: 'waiting',
          touchedAtMs: 2000,
          href: null,
        },
      ],
    };
    const sent: string[][] = [];
    on('process.run', (_, event) => {
      const request = JSON.parse(event.init?.stdin ?? '{}') as {
        action: string;
        group?: Snapshot['groups'][number];
        chatKeys?: string[];
        id?: string;
        name?: string;
      };
      if (request.action === 'save-group' && request.group)
        data = { ...data, groups: [request.group] };
      if (request.action === 'rename-group')
        data = {
          ...data,
          groups: data.groups.map((group) =>
            group.id === request.id
              ? { ...group, name: request.name ?? group.name }
              : group,
          ),
        };
      if (request.action === 'send') sent.push(request.chatKeys ?? []);
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify(
            request.action === 'snapshot' ? data : { ok: true },
          ),
          stderr: '',
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      };
    });
    on('ui.open', () => ({ value: { isPlaced: true } }));
    await $.command.run({
      command: 'command-central',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 80 },
    });
    const panel = await $.ui.mount({
      plugin: 'command-central',
      component: 'Pane',
      requestId: 'command-central',
      surface: 'desktop',
      props: {
        title: 'Command Central',
        isFocused: true,
        bodyColumns: 80,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 40 },
        view: {},
      },
    });
    await panel.press({ key: `select:${chatKey}` });
    await panel.press({ key: `select:${otherKey}` });
    await panel.input({
      key: 'group-name',
      text: 'Synthetic group',
      kind: 'change',
    });
    await panel.press({ key: 'create-group' });
    expect(data.groups[0]?.chatKeys).toEqual([chatKey, otherKey]);
    await panel.select({ key: 'group', value: data.groups[0]!.id });
    await panel.press({ key: `select:${otherKey}` });
    await panel.input({
      key: 'group-name',
      text: 'Renamed synthetic group',
      kind: 'change',
    });
    await panel.press({ key: 'save-group' });
    expect(data.groups[0]?.name).toBe('Renamed synthetic group');
    expect(data.groups[0]?.chatKeys).toEqual([chatKey, otherKey]);
    await panel.press({ key: `select:${otherKey}` });
    await panel.input({
      key: 'message',
      text: 'Synthetic instruction',
      kind: 'change',
    });
    await panel.press({ key: 'send' });
    expect(sent).toEqual([[chatKey, otherKey]]);
    await panel.unmount();
  },
);
