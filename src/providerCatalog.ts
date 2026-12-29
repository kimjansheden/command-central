import { extraSource } from '../shared/extraSources';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { readJsonProcess } from './jsonProcess';
import { geminiRuntime } from './geminiRuntime';
import { parseArgs } from 'node:util';
import {
  centralConfigDigest,
  type CentralConfig,
  type CentralRequest,
} from './config';
import { choiceUnavailable, daybreakUnavailable } from './refused';

const Model = z.object({
  id: z.string().min(1),
  label: z.string(),
  efforts: z.array(z.string()),
  /** The full model id the entry stands for, when the provider lists an alias. */
  resolvesTo: z.string().optional(),
  /** Codex lets this account turn Daybreak on and off with the model. */
  daybreak: z.boolean().optional(),
});
export const ProviderCatalog = z.object({
  models: z.array(Model),
  source: z.string(),
  fetchedAtMs: z.number(),
  error: z.string().optional(),
  defaultModel: z.string().optional(),
});

/** Codex names one program per level of Daybreak, and `standard` for none. */
function offersDaybreak(programs: string[]): boolean {
  return (
    programs.includes('standard') &&
    programs.some((program) => program.startsWith('daybreak'))
  );
}

/** Parses only selectable models and their declared choices from Codex's account-bound cache. */
export function codexCatalog(value: unknown): z.infer<typeof ProviderCatalog> {
  const cached = z
    .object({
      fetched_at: z.string(),
      models: z.array(
        z.object({
          slug: z.string(),
          display_name: z.string(),
          visibility: z.string(),
          supported_reasoning_levels: z.array(z.object({ effort: z.string() })),
          available_access_programs: z
            .object({ cyber: z.array(z.string()) })
            .nullish(),
        }),
      ),
    })
    .parse(value);
  return {
    source: 'Codex modellkatalog',
    fetchedAtMs: Date.parse(cached.fetched_at),
    models: cached.models
      .filter((model) => model.visibility === 'list')
      .map((model) => ({
        id: model.slug,
        label: model.display_name,
        efforts: model.supported_reasoning_levels.map((level) => level.effort),
        ...(offersDaybreak(model.available_access_programs?.cyber ?? [])
          ? { daybreak: true }
          : {}),
      })),
  };
}

/** Selects model metadata from Claude's SDK initialization response; commands and account details are discarded. */
export function claudeCatalog(value: unknown): z.infer<typeof ProviderCatalog> {
  const response = z
    .object({
      models: z.array(
        z.object({
          value: z.string(),
          displayName: z.string(),
          resolvedModel: z.string().optional(),
          supportedEffortLevels: z.array(z.string()).optional(),
        }),
      ),
    })
    .parse(value);
  return {
    source: 'Claude CLI modellkatalog',
    fetchedAtMs: Date.now(),
    ...(response.models.some((model) => model.value === 'default')
      ? { defaultModel: 'default' }
      : {}),
    models: response.models.map((model) => ({
      id: model.value,
      label: model.displayName,
      efforts: model.supportedEffortLevels ?? [],
      ...(model.resolvedModel && model.resolvedModel !== model.value
        ? { resolvesTo: model.resolvedModel }
        : {}),
    })),
  };
}

/** Windows npm installations expose a shell shim beside the package's native CLI. */
function claudeExecutable(): string {
  if (process.platform === 'win32') {
    for (const folder of (process.env.PATH ?? '').split(path.delimiter)) {
      if (!path.isAbsolute(folder)) continue;
      const exe = path.join(folder, 'claude.exe');
      if (existsSync(exe)) return exe;
      const packaged = path.join(
        folder,
        'node_modules',
        '@anthropic-ai',
        'claude-code',
        'bin',
        'claude.exe',
      );
      if (existsSync(path.join(folder, 'claude.cmd')) && existsSync(packaged))
        return packaged;
    }
  }
  return 'claude';
}

/** Sends only the SDK initialize control message. No prompt, inference or provider chat is submitted. */
async function initializeClaude(): Promise<unknown> {
  const request = {
    type: 'control_request',
    request_id: 'catalog',
    request: { subtype: 'initialize' },
  };
  return readJsonProcess(
    [
      claudeExecutable(),
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
    ],
    `${JSON.stringify(request)}\n`,
    (value) => {
      const message = z
        .object({
          type: z.literal('control_response'),
          response: z.object({
            request_id: z.literal('catalog'),
            response: z.unknown(),
          }),
        })
        .safeParse(value);
      return message.success ? message.data.response.response : undefined;
    },
  );
}

/** Runs the registry reader beside the installed Gemini CLI, including the selected WSL distribution. */
async function geminiCatalog(config: CentralConfig, folder?: string) {
  const { command, provider } = await geminiRuntime(
    config,
    'gemini-catalog.mjs',
  );
  const { values } = parseArgs({
    args: provider.slice(1),
    options: { model: { type: 'string', short: 'm' } },
    strict: false,
    allowPositionals: true,
  });
  if (typeof values.model === 'string' && values.model)
    command.push('--default-model', values.model);
  if (provider.includes('--skip-trust')) command.push('--trust-project');
  if (folder) command.push('--project-default');
  return ProviderCatalog.parse(
    await readJsonProcess(
      command,
      '',
      (value) => (ProviderCatalog.safeParse(value).success ? value : undefined),
      true,
      folder,
    ),
  );
}

/** Reads provider-declared metadata; an unavailable catalog stays explicit instead of inventing choices. */
async function loadProviderCatalog(
  config: CentralConfig,
  provider: 'claude' | 'codex' | 'gemini',
  folder?: string,
) {
  try {
    if (provider === 'claude') return claudeCatalog(await initializeClaude());
    if (provider === 'codex')
      return codexCatalog(
        JSON.parse(
          await readFile(
            path.join(config.codexHome, 'models_cache.json'),
            'utf8',
          ),
        ),
      );
    return await geminiCatalog(config, folder);
  } catch {
    return {
      models: [],
      source: provider,
      fetchedAtMs: Date.now(),
      error:
        'Modellkatalogen kunde inte läsas. Kontrollera att providerns CLI är installerad och inloggad.',
    };
  }
}

const inFlight = new Map<string, Promise<z.infer<typeof ProviderCatalog>>>();

/** Coalesces simultaneous reads for the same provider/configuration without retaining a stale catalog. */
export function readProviderCatalog(
  config: CentralConfig,
  provider: 'claude' | 'codex' | 'gemini',
  folder?: string,
) {
  const key = JSON.stringify([centralConfigDigest(config), provider, folder]);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const loading = loadProviderCatalog(config, provider, folder).finally(() =>
    inFlight.delete(key),
  );
  inFlight.set(key, loading);
  return loading;
}

/** Pins a request without a model to the declared default; unknown or incompatible defaults never discard a choice. */
export function resolveProviderChoice<
  T extends {
    model?: string | undefined;
    effort?: string | undefined;
    daybreak?: boolean | undefined;
  },
>(catalog: z.infer<typeof ProviderCatalog>, request: T): T {
  if (!request.model && !request.effort && !request.daybreak) return request;
  const id = request.model || catalog.defaultModel;
  const model = catalog.models.find((entry) => entry.id === id);
  if (!model || (request.effort && !model.efforts.includes(request.effort)))
    throw choiceUnavailable();
  if (request.daybreak && !model.daybreak) throw daybreakUnavailable();
  return model.id === request.model ? request : { ...request, model: model.id };
}

/** Resolves and validates against the provider's current catalog in the target project before creation. */
export async function validateProviderChoice(
  config: CentralConfig,
  request: Extract<CentralRequest, { action: 'create-chat' }>,
) {
  if (extraSource(request.provider)) {
    if (request.model || request.effort || request.daybreak !== undefined)
      throw Error('Använd klientens standardmodell och nivå.');
    return request;
  }
  if (!request.model && !request.effort && !request.daybreak) return request;
  return resolveProviderChoice(
    await readProviderCatalog(config, request.provider, request.folder),
    request,
  );
}
