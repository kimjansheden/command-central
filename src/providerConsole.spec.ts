import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  nativeCatalog,
  resumeArgs,
  consoleRequest,
  parseReply,
  providerConsole,
} from './providerConsole';
import { CentralRequestSchema } from './config';

describe('agent controls', () => {
  const base = {
    action: 'provider-console',
    provider: 'kimi',
    operation: 'list',
  } as const;
  it('keeps Bot cloud operations separate from the Build CLI', async () => {
    const request = { ...base, provider: 'grok-bot' as const };
    expect(CentralRequestSchema.safeParse(request).success).toBe(true);
    expect(() => resumeArgs('grok-bot', randomUUID())).toThrow();
    await expect(
      providerConsole(undefined, { ...request, operation: 'stop' }),
    ).rejects.toThrow('molnkörningen');
    const home = await mkdtemp(path.join(tmpdir(), 'bot-'));
    try {
      const id = randomUUID(),
        dir = path.join(
          home,
          '.local/state/agent-channel-bridge/live/grok-bot',
        );
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, id + '.jsonl'), '');
      expect(
        (await nativeCatalog('grok-bot', home)).map((row) => row.session),
      ).toEqual([id]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it('selects a native transcript and builds an exact terminal resume', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'history-'));
    try {
      const folder = path.join(root, '.gemini/antigravity-cli/conversations');
      await mkdir(folder, { recursive: true });
      const id = randomUUID();
      await writeFile(path.join(folder, id + '.db'), '');
      const logs = path.join(folder, '../brain', id, '.system_generated/logs');
      await mkdir(logs, { recursive: true });
      await writeFile(path.join(logs, 'transcript.jsonl'), '');
      await writeFile(path.join(folder, 'settings.db'), '');
      expect(
        (await nativeCatalog('antigravity', root)).map((row) => row.session),
      ).toEqual([id]);
      for (const [provider, flag] of [
        ['antigravity', '--conversation'],
        ['muse', 'resume'],
        ['grok', '--resume'],
        ['kimi', '--session'],
      ] as const)
        expect(resumeArgs(provider, id)).toEqual([flag, id]);
      expect(() => resumeArgs('grok', '--help')).toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('accepts only fixed providers and exact identifiers', () => {
    for (const provider of ['kimi', 'grok', 'muse', 'antigravity'])
      expect(
        CentralRequestSchema.safeParse({ ...base, provider }).success,
      ).toBe(true);
    for (const invalid of [
      { provider: 'unknown' },
      { session: '../file' },
      { command: 'anything' },
      { operation: 'shell' },
    ])
      expect(consoleRequest.safeParse({ ...base, ...invalid }).success).toBe(
        false,
      );
  });
  it('requires a matching response and session', () => {
    const session = 'session_' + randomUUID();
    const raw = JSON.stringify({
      provider: 'kimi',
      session,
      status: 'replied',
      response: 'ok',
    });
    expect(parseReply(raw, 'kimi', session).response).toBe('ok');
    expect(() => parseReply(raw, 'grok')).toThrow();
    expect(() => parseReply(raw, 'kimi', randomUUID())).toThrow();
    expect(() => parseReply(raw.replace('"ok"', '""'), 'kimi')).toThrow();
  });
  it('runs one bridge turn per request and returns its response', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'provider-'));
    try {
      const scripts = path.join(root, 'agent-channel-bridge/scripts');
      await mkdir(scripts, { recursive: true });
      await writeFile(path.join(scripts, 'provider_turn.mjs'), '');
      await writeFile(
        path.join(scripts, 'mailbox_send.mjs'),
        "const arg=k=>process.argv[process.argv.indexOf(k)+1];console.log(JSON.stringify({provider:'kimi',session:arg('--to').split('.')[1],status:'replied',response:arg('--message')}))",
      );
      const req = {
        ...base,
        id: randomUUID(),
        folder: root,
        operation: 'send' as const,
        session: 'session_' + randomUUID(),
        text: 'test & test',
      };
      await Promise.all([
        providerConsole(root, req),
        providerConsole(root, req),
      ]);
      await expect
        .poll(async () => {
          await wait(20);
          const state = await providerConsole(root, base);
          return 'runs' in state
            ? state.runs.filter((r) => r.id === req.id).map((r) => r.response)
            : [];
        })
        .toEqual([req.text]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

import { launchExtra, providerStarts } from './providerStart';
import type { CentralConfig } from './config';
it('launches a bridge session with the new chat identity', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'start-'));
  try {
    const scripts = path.join(root, 'agent-channel-bridge/scripts');
    await mkdir(scripts, { recursive: true });
    const session = randomUUID();
    await writeFile(path.join(scripts, 'provider_turn.mjs'), '');
    await writeFile(
      path.join(scripts, 'mailbox_send.mjs'),
      'console.log(JSON.stringify(' +
        JSON.stringify({
          provider: 'grok',
          session,
          status: 'replied',
          response: 'done',
        }) +
        '))',
    );
    const config = { skillsRoot: root, providerHome: root } as CentralConfig;
    expect(providerStarts(config)).toContain('grok');
    expect(providerStarts(config)).not.toContain('grok-bot');
    const req = {
      requestId: randomUUID(),
      folder: root,
      title: 'Demo',
      prompt: 'test',
    };
    expect(
      CentralRequestSchema.safeParse({
        ...req,
        action: 'create-chat',
        provider: 'grok',
      }).success,
    ).toBe(true);
    expect(await launchExtra(config, 'grok', req)).toMatchObject({
      state: 'created',
      chat: { key: 'grok:' + session, title: 'Demo', nativeId: session },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
