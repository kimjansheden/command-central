import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  codexTurnArguments,
  readChatSettings,
  validateChatSettings,
  type ChatSettings,
} from './chatSettings';
import type { CentralConfig } from './config';
import { readProviderCatalog } from './providerCatalog';

vi.mock('./providerCatalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./providerCatalog')>()),
  readProviderCatalog: vi.fn(),
}));

// Invented ids and models.
const CODEX = 'codex:10000000-0000-4000-8000-000000000001';
const CLAUDE = 'claude:local_10000000-0000-4000-8000-000000000002';
const GEMINI = 'gemini:10000000-0000-4000-8000-000000000003';

let root: string;
let config: CentralConfig;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'central-chat-settings-'));
  config = {
    dataDir: root,
    orderRegisterDir: root,
    codexHome: root,
    claudeSessionRoots: [root],
    claudeTranscriptRoot: root,
    relations: [],
  };
  vi.mocked(readProviderCatalog).mockResolvedValue({
    source: 'Synthetic catalog',
    fetchedAtMs: 1000,
    defaultModel: 'synthetic-large',
    models: [
      {
        id: 'synthetic-large',
        label: 'Large',
        efforts: ['low', 'xhigh'],
        daybreak: true,
      },
      { id: 'synthetic-small', label: 'Small', efforts: ['low', 'high'] },
      { id: 'synthetic-plain', label: 'Plain', efforts: [] },
    ],
  });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** `daybreak` stands for the columns that a Codex version with the choice has. */
function storeCodex(
  model: string | null,
  effort: string | null,
  daybreak?: { source: string | null; saved: 0 | 1 | null },
): void {
  const db = new DatabaseSync(path.join(root, 'state_5.sqlite'));
  db.exec(
    `CREATE TABLE threads (id TEXT PRIMARY KEY, model TEXT, reasoning_effort TEXT${daybreak ? ', thread_source TEXT, daybreak_enabled INTEGER' : ''})`,
  );
  const values = [
    CODEX.slice('codex:'.length),
    model,
    effort,
    ...(daybreak ? [daybreak.source, daybreak.saved] : []),
  ];
  db.prepare(
    `INSERT INTO threads VALUES (${values.map(() => '?').join(', ')})`,
  ).run(...values);
  db.close();
}

async function storeClaude(settings: ChatSettings): Promise<void> {
  const folder = path.join(root, 'account', 'organization');
  await mkdir(folder, { recursive: true });
  const sessionId = CLAUDE.slice('claude:'.length);
  await writeFile(
    path.join(folder, `${sessionId}.json`),
    JSON.stringify({ sessionId, ...settings }),
  );
}

const validate = (chatKey: string, settings: ChatSettings) =>
  validateChatSettings(config, chatKey, settings);

it('reads what each provider has stored, with null for a value it does not record', async () => {
  storeCodex('synthetic-small', 'high');
  await storeClaude({ model: 'synthetic-large' });
  expect(await readChatSettings(config, CODEX)).toEqual({
    model: 'synthetic-small',
    effort: 'high',
  });
  expect(await readChatSettings(config, CLAUDE)).toEqual({
    model: 'synthetic-large',
    effort: null,
  });
});

it.each([
  ['user', 1, true],
  ['user', 0, false],
  [null, null, null],
  ['agent_created_thread', 1, undefined],
] as const)(
  'reads the Daybreak choice of a Codex chat started by %s with %s saved as %s',
  async (source, saved, daybreak) => {
    storeCodex('synthetic-large', 'low', { source, saved });
    expect((await readChatSettings(config, CODEX)).daybreak).toBe(daybreak);
  },
);

it('turns Daybreak on only where the chat and its resulting model allow it', async () => {
  storeCodex('synthetic-large', 'low', { source: 'user', saved: null });
  expect(await validate(CODEX, { daybreak: true })).toEqual({ daybreak: true });
  expect(await validate(CODEX, { daybreak: false })).toEqual({
    daybreak: false,
  });
  await expect(
    validate(CODEX, { model: 'synthetic-small', daybreak: true }),
  ).rejects.toThrow('Modellen har inte Daybreak');
  expect(
    await validate(CODEX, { model: 'synthetic-small', daybreak: false }),
  ).toEqual({ model: 'synthetic-small', daybreak: false });
  await storeClaude({ model: 'synthetic-large' });
  await expect(validate(CLAUDE, { daybreak: false })).rejects.toThrow(
    'Modellen har inte Daybreak',
  );
});

it('does not hold a level the chat keeps against a Daybreak choice', async () => {
  storeCodex('synthetic-large', 'ultra', { source: 'user', saved: 1 });
  expect(await validate(CODEX, { daybreak: false })).toEqual({
    daybreak: false,
  });
});

it('ends Daybreak when the chat gets a model without it', async () => {
  storeCodex('synthetic-large', 'low', { source: 'user', saved: 1 });
  expect(await validate(CODEX, { model: 'synthetic-small' })).toEqual({
    model: 'synthetic-small',
    daybreak: false,
  });
  expect(await validate(CODEX, { effort: 'xhigh' })).toEqual({
    effort: 'xhigh',
  });
});

it('refuses a Daybreak choice in a chat where Codex follows none', async () => {
  storeCodex('synthetic-large', 'low', {
    source: 'agent_created_thread',
    saved: 1,
  });
  for (const daybreak of [true, false])
    await expect(validate(CODEX, { daybreak })).rejects.toThrow(
      'Modellen har inte Daybreak',
    );
  expect(await validate(CODEX, { model: 'synthetic-small' })).toEqual({
    model: 'synthetic-small',
  });
});

it('refuses a chat that is absent or whose provider cannot switch', async () => {
  storeCodex('synthetic-small', 'high');
  await expect(
    readChatSettings(config, 'codex:10000000-0000-4000-8000-000000000009'),
  ).rejects.toThrow('Chat not found');
  await expect(readChatSettings(config, CLAUDE)).rejects.toThrow(
    'Chat not found',
  );
  await expect(readChatSettings(config, GEMINI)).rejects.toThrow(
    'cannot be changed',
  );
  await expect(validate(GEMINI, { effort: 'low' })).rejects.toThrow(
    'cannot be changed',
  );
});

it('checks a level chosen alone against the stored model, not the provider default', async () => {
  storeCodex('synthetic-small', 'low');
  await validate(CODEX, { effort: 'high' });
  await expect(validate(CODEX, { effort: 'xhigh' })).rejects.toThrow(
    'Modellen eller nivån är inte tillgänglig',
  );
});

it('checks a model chosen alone against the stored level', async () => {
  storeCodex('synthetic-large', 'xhigh');
  await expect(validate(CODEX, { model: 'synthetic-small' })).rejects.toThrow(
    'Modellen eller nivån är inte tillgänglig',
  );
  await validate(CODEX, { model: 'synthetic-small', effort: 'high' });
  // A model without declared levels has nothing the stored level could conflict with.
  await validate(CODEX, { model: 'synthetic-plain' });
  await expect(validate(CODEX, { model: 'synthetic-absent' })).rejects.toThrow(
    'Modellen eller nivån är inte tillgänglig',
  );
});

it('accepts any level the catalog knows when it does not list the stored model', async () => {
  await storeClaude({ model: 'synthetic-app-name', effort: 'low' });
  await validate(CLAUDE, { effort: 'xhigh' });
  await expect(validate(CLAUDE, { effort: 'ultra' })).rejects.toThrow(
    'Modellen eller nivån är inte tillgänglig',
  );
});

it('treats an alias and the full model id a provider stores as the same model', async () => {
  vi.mocked(readProviderCatalog).mockResolvedValue({
    source: 'Synthetic catalog',
    fetchedAtMs: 1000,
    models: [
      {
        id: 'large',
        label: 'Large',
        efforts: ['low', 'xhigh'],
        resolvesTo: 'synthetic-large-1',
      },
      {
        id: 'small',
        label: 'Small',
        efforts: ['low'],
        resolvesTo: 'synthetic-small-1',
      },
    ],
  });
  await storeClaude({ model: 'synthetic-small-1', effort: 'low' });
  expect(await validate(CLAUDE, { model: 'large', effort: 'xhigh' })).toEqual({
    model: 'synthetic-large-1',
    effort: 'xhigh',
  });
  expect(await validate(CLAUDE, { effort: 'low' })).toEqual({ effort: 'low' });
  await expect(validate(CLAUDE, { effort: 'xhigh' })).rejects.toThrow(
    'Modellen eller nivån är inte tillgänglig',
  );
});

it('gives the bridge only the chosen values for a Codex turn', () => {
  expect(codexTurnArguments({})).toEqual([]);
  expect(codexTurnArguments({ effort: 'low' })).toEqual(['--thinking', 'low']);
  expect(
    codexTurnArguments({ model: 'synthetic-small', effort: 'low' }),
  ).toEqual(['--model', 'synthetic-small', '--thinking', 'low']);
  expect(codexTurnArguments({ daybreak: true })).toEqual(['--daybreak', 'on']);
  expect(codexTurnArguments({ daybreak: false })).toEqual([
    '--daybreak',
    'off',
  ]);
});

it('refuses every choice when the catalog cannot be read', async () => {
  await storeClaude({ model: 'synthetic-large', effort: 'low' });
  vi.mocked(readProviderCatalog).mockResolvedValue({
    source: 'claude',
    fetchedAtMs: 1000,
    models: [],
    error: 'Synthetic failure',
  });
  await expect(validate(CLAUDE, { effort: 'low' })).rejects.toThrow();
  await expect(
    validate(CLAUDE, { model: 'synthetic-large' }),
  ).rejects.toThrow();
});
