import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  claudeCatalog,
  codexCatalog,
  validateProviderChoice,
  readProviderCatalog,
  resolveProviderChoice,
} from './providerCatalog';
import { daybreakFor, findModel } from '../shared/modelCatalog';

const cache = {
  fetched_at: '2035-01-01T00:00:00Z',
  models: [
    {
      slug: 'synthetic-visible',
      display_name: 'Synthetic visible',
      visibility: 'list',
      supported_reasoning_levels: [
        { effort: 'low' },
        { effort: 'custom-level' },
      ],
    },
    {
      slug: 'synthetic-hidden',
      display_name: 'Synthetic hidden',
      visibility: 'hide',
      supported_reasoning_levels: [],
    },
  ],
};
it('uses provider-declared effort lists and excludes hidden Codex entries', () => {
  expect(codexCatalog(cache).models).toEqual([
    {
      id: 'synthetic-visible',
      label: 'Synthetic visible',
      efforts: ['low', 'custom-level'],
    },
  ]);
  expect(
    claudeCatalog({
      models: [
        {
          value: 'synthetic-a',
          displayName: 'Synthetic A',
          resolvedModel: 'synthetic-a-1',
          supportedEffortLevels: ['medium'],
        },
        { value: 'synthetic-b', displayName: 'Synthetic B' },
      ],
    }).models,
  ).toEqual([
    {
      id: 'synthetic-a',
      label: 'Synthetic A',
      efforts: ['medium'],
      resolvesTo: 'synthetic-a-1',
    },
    { id: 'synthetic-b', label: 'Synthetic B', efforts: [] },
  ]);
});

it('offers Daybreak only for Codex models that this account can run both with and without it', () => {
  const [entry] = cache.models;
  const daybreak = (programs?: { cyber: string[] } | null) =>
    codexCatalog({
      ...cache,
      models: [{ ...entry, available_access_programs: programs }],
    }).models[0]?.daybreak;
  expect(daybreak({ cyber: ['standard', 'daybreak_blue'] })).toBe(true);
  expect(daybreak({ cyber: ['standard', 'daybreak_red'] })).toBe(true);
  for (const programs of [
    { cyber: ['standard'] },
    { cyber: ['daybreak_red'] },
    { cyber: [] },
    null,
    undefined,
  ])
    expect(daybreak(programs)).toBeUndefined();
});

it('turns Daybreak on only with a model that offers it, and off with any', () => {
  const catalog = {
    source: 'Synthetic catalog',
    fetchedAtMs: 1000,
    models: [
      { id: 'synthetic-a', label: 'A', efforts: [], daybreak: true },
      { id: 'synthetic-b', label: 'B', efforts: [] },
    ],
  };
  const choose = (model: string | undefined, daybreak: boolean) =>
    resolveProviderChoice(catalog, { model, daybreak });
  expect(choose('synthetic-a', true)).toEqual({
    model: 'synthetic-a',
    daybreak: true,
  });
  expect(choose('synthetic-b', false).daybreak).toBe(false);
  expect(choose(undefined, false)).toEqual({ daybreak: false });
  expect(() => choose('synthetic-b', true)).toThrow(
    'Modellen har inte Daybreak',
  );
  expect(() => choose(undefined, true)).toThrow();
});

it('keeps, sets or ends a Daybreak choice by what the model offers', () => {
  const [offers, lacks] = [{ daybreak: true }, {}];
  expect(daybreakFor(offers, true)).toBeUndefined();
  expect(daybreakFor(lacks, true)).toBe(false);
  expect(daybreakFor(lacks, false)).toBeUndefined();
  expect(daybreakFor(lacks, null)).toBeUndefined();
  expect(daybreakFor(undefined, true)).toBeUndefined();
  expect(daybreakFor(offers, false, true)).toBe(true);
  expect(daybreakFor(lacks, undefined, false)).toBe(false);
});

it('finds a model by its catalog id or the id it stands for, before the default entry', () => {
  const models = [
    { id: 'default', resolvesTo: 'synthetic-a-1' },
    { id: 'a', resolvesTo: 'synthetic-a-1' },
    { id: 'default-only', resolvesTo: 'synthetic-b-1' },
  ];
  expect(findModel(models, 'default')?.id).toBe('default');
  expect(findModel(models, 'synthetic-a-1')?.id).toBe('a');
  expect(findModel(models.slice(0, 1), 'synthetic-a-1')?.id).toBe('default');
  expect(findModel(models, 'synthetic-c-1')).toBeUndefined();
  expect(findModel(models, null)).toBeUndefined();
});

it('pins an effort-only request to a compatible declared default and refuses unknown or incompatible defaults', () => {
  const request = {
    action: 'create-chat' as const,
    requestId: '80000000-0000-4000-8000-000000000007',
    provider: 'gemini' as const,
    folder: '/synthetic-project',
    prompt: 'Synthetic assignment',
    effort: 'medium',
  };
  const catalog = {
    source: 'Synthetic catalog',
    fetchedAtMs: 1000,
    defaultModel: 'synthetic-a',
    models: [
      { id: 'synthetic-a', label: 'Synthetic A', efforts: ['low', 'medium'] },
      { id: 'synthetic-b', label: 'Synthetic B', efforts: ['high'] },
    ],
  };
  expect(resolveProviderChoice(catalog, request)).toMatchObject({
    model: 'synthetic-a',
    effort: 'medium',
  });
  expect(request).not.toHaveProperty('model');
  expect(() =>
    resolveProviderChoice({ ...catalog, defaultModel: undefined }, request),
  ).toThrow();
  expect(() =>
    resolveProviderChoice({ ...catalog, defaultModel: 'synthetic-b' }, request),
  ).toThrow();
  expect(
    resolveProviderChoice(catalog, {
      ...request,
      model: 'synthetic-b',
      effort: 'high',
    }).model,
  ).toBe('synthetic-b');
});

it('coalesces concurrent reads but reads the updated provider cache after completion', async () => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), 'central-model-cache-test-'),
  );
  try {
    const config = {
      dataDir: root,
      orderRegisterDir: root,
      codexHome: root,
      claudeSessionRoots: [root],
      claudeTranscriptRoot: root,
      relations: [],
    };
    const file = path.join(root, 'models_cache.json');
    await writeFile(file, JSON.stringify(cache));
    const first = readProviderCatalog(config, 'codex');
    expect(readProviderCatalog(config, 'codex')).toBe(first);
    await first;
    await writeFile(file, JSON.stringify({ ...cache, models: [] }));
    expect((await readProviderCatalog(config, 'codex')).models).toEqual([]);
  } finally {
    expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(root)).toMatch(/^central-model-cache-test-/);
    await rm(root, { recursive: true, force: true });
  }
});
it('rejects undeclared effort/model combinations before launch, while allowing provider defaults', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'central-models-test-'));
  try {
    const config = {
      dataDir: root,
      orderRegisterDir: root,
      codexHome: root,
      claudeSessionRoots: [root],
      claudeTranscriptRoot: root,
      relations: [],
    };
    await writeFile(
      path.join(root, 'models_cache.json'),
      JSON.stringify(cache),
    );
    const request = {
      action: 'create-chat' as const,
      requestId: '80000000-0000-4000-8000-000000000001',
      provider: 'codex' as const,
      folder: root,
      prompt: 'Synthetic assignment',
    };
    await validateProviderChoice(config, request);
    await validateProviderChoice(config, {
      ...request,
      model: 'synthetic-visible',
      effort: 'custom-level',
    });
    await expect(
      validateProviderChoice(config, {
        ...request,
        model: 'synthetic-visible',
        effort: 'undeclared',
      }),
    ).rejects.toThrow();
    await expect(
      validateProviderChoice(config, { ...request, effort: 'low' }),
    ).rejects.toThrow();
    await expect(
      validateProviderChoice(config, { ...request, model: 'synthetic-hidden' }),
    ).rejects.toThrow();
  } finally {
    expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(root)).toMatch(/^central-models-test-/);
    await rm(root, { recursive: true, force: true });
  }
});
