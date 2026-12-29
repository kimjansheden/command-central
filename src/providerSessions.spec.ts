import { it, expect } from 'vitest';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { extraPage, listExtra } from './providerSessions';
import { ChatKey } from './config';
it('lists native headless agents and subagents once and reads only visible Grok messages', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'session-reader-'));
  try {
    const journal = path.join(
      home,
      '.local/state/agent-channel-bridge/live/grok',
    );
    await mkdir(journal, { recursive: true });
    const id = randomUUID();
    const folder = path.join(home, '.grok/sessions/project', id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(journal, id + '.jsonl'), '');
    await writeFile(
      path.join(folder, 'summary.json'),
      JSON.stringify({
        info: { id, cwd: home },
        session_kind: 'headless',
        generated_title: 'Paint',
        current_model_id: 'local-model',
      }),
    );
    await writeFile(
      path.join(folder, 'chat_history.jsonl'),
      [
        {
          type: 'user',
          synthetic_reason: 'project_instructions',
          content: 'ignore',
        },
        { type: 'user', content: 'request', prompt_index: 0 },
        { type: 'reasoning', content: 'private' },
        { type: 'assistant', content: 'reply' },
      ]
        .map((a) => JSON.stringify(a))
        .join('\n') + '\n{',
    );
    await writeFile(
      path.join(folder, 'updates.jsonl'),
      JSON.stringify({
        params: { update: { sessionUpdate: 'turn_completed' } },
      }),
    );
    const child = randomUUID(),
      childFolder = path.join(folder, '..', child);
    await mkdir(childFolder);
    await writeFile(
      path.join(childFolder, 'summary.json'),
      JSON.stringify({
        info: { id: child, cwd: home },
        session_kind: 'subagent',
        generated_title: 'Review',
      }),
    );
    await writeFile(path.join(childFolder, 'chat_history.jsonl'), '');
    const chats = await listExtra(home, 'grok');
    expect(chats).toHaveLength(2);
    expect(chats.find((c) => c.nativeId === id)).toMatchObject({
      title: 'Paint',
      project: home,
      status: 'idle',
      key: 'grok:' + id,
    });
    expect(chats.find((c) => c.nativeId === child)?.title).toContain(
      'Underagent',
    );
    expect(
      (await extraPage(home, 'grok', id, {})).items.map((i) => i.text),
    ).toEqual(['request', 'reply']);
    for (const source of ['kimi', 'grok', 'muse', 'antigravity', 'grok-bot'])
      expect(ChatKey.safeParse(source + ':' + id).success).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
