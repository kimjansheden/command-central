import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { consoleRequest, parseReply, providerConsole } from './providerConsole';
import { CentralRequestSchema } from './config';

describe('agent controls', () => {
  const base = {
    action: 'provider-console',
    provider: 'kimi',
    operation: 'list',
  } as const;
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
