import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  readGeminiHistory,
  readGeminiConversation,
  geminiSession,
} from './geminiHistory';

it('enumerates Gemini history, deduplicates ids, resolves projects and pages message content without changing the store', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'central-gemini-'));
  const id = '10000000-0000-4000-8000-000000000003';
  const config = {
    dataDir: temporary,
    orderRegisterDir: temporary,
    codexHome: temporary,
    claudeSessionRoots: [],
    claudeTranscriptRoot: temporary,
    relations: [],
    geminiHomes: [temporary],
  };
  const project = path.join(temporary, 'tmp', 'example');
  const file = path.join(project, 'chats', 'session-example.json');
  const data = {
    sessionId: id,
    startTime: '2026-01-01T10:00:00Z',
    lastUpdated: '2026-01-01T11:00:00Z',
    summary: 'Synthetic Gemini',
    messages: Array.from({ length: 65 }, (_, index) => ({
      id: `item-${index}`,
      type: index % 2 ? 'gemini' : 'user',
      timestamp: '2026-01-01T10:00:00Z',
      content: index % 2 ? `Answer ${index}` : [{ text: `Question ${index}` }],
    })),
  };
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
    await writeFile(path.join(project, '.project_root'), '/synthetic/project');
    const history = await readGeminiHistory(config);
    expect(history).toMatchObject({
      ok: true,
      chats: [{ key: `gemini:${id}`, project: '/synthetic/project' }],
    });
    const latest = await readGeminiConversation(config, id, {});
    expect(latest.items).toHaveLength(60);
    expect(latest.before).toBe('o5');
    expect(
      (await readGeminiConversation(config, id, { before: latest.before! }))
        .items[0]?.text,
    ).toBe('Question 0');
    expect((await geminiSession(config, id)).home).toBe(temporary);
    data.messages.push({
      id: 'new',
      type: 'gemini',
      timestamp: data.lastUpdated,
      content: 'New answer',
    });
    await writeFile(file, JSON.stringify(data));
    expect(
      (await readGeminiConversation(config, id, {})).items.at(-1)?.text,
    ).toBe('New answer');
    await writeFile(path.join(project, 'chats', 'session-broken.json'), '{');
    expect((await readGeminiHistory(config)).ok).toBe(false);
    expect(
      await readGeminiHistory({
        ...config,
        geminiHomes: [path.join(temporary, 'missing')],
      }),
    ).toMatchObject({ ok: false, chats: [{ key: `gemini:${id}` }] });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
