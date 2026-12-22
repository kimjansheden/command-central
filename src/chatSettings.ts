import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { findSessionFile } from '../chat-core/main/sources/claude/transcriptPage';
import { createNodeReadOnlyFs } from '../chat-core/main/sources/fs';
import { findModel } from '../shared/modelCatalog';
import type { CentralConfig } from './config';
import { readProviderCatalog, resolveProviderChoice } from './providerCatalog';

/** A reply's requested model and reasoning level; an omitted value keeps the chat's own. */
export type ChatSettings = {
  model?: string | undefined;
  effort?: string | undefined;
};

/** What the provider has stored for the chat's next turn; null when it records none. */
export type StoredChatSettings = {
  model: string | null;
  effort: string | null;
};

export function hasChatSettings(settings: ChatSettings): boolean {
  return Boolean(settings.model || settings.effort);
}

/** Every Codex thread's stored settings by native id; throws when the state database cannot be read. */
export function readCodexSettings(
  config: CentralConfig,
): Map<string, StoredChatSettings> {
  const db = new DatabaseSync(path.join(config.codexHome, 'state_5.sqlite'), {
    readOnly: true,
  });
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  try {
    return new Map(
      db
        .prepare('SELECT id, model, reasoning_effort FROM threads')
        .all()
        .map((row) => [
          String(row['id']),
          { model: text(row['model']), effort: text(row['reasoning_effort']) },
        ]),
    );
  } finally {
    db.close();
  }
}

const ClaudeSession = z.object({
  model: z.string().nullish(),
  effort: z.string().nullish(),
});

/** Reads the values from Claude Desktop's own session record; throws when it is missing or unreadable. */
async function readClaudeSettings(
  config: CentralConfig,
  nativeId: string,
): Promise<StoredChatSettings> {
  const file = await findSessionFile(
    createNodeReadOnlyFs(),
    config.claudeSessionRoots,
    nativeId,
  );
  if (!file) throw new Error('Chat not found');
  const session = ClaudeSession.parse(JSON.parse(await readFile(file, 'utf8')));
  return { model: session.model ?? null, effort: session.effort ?? null };
}

/** Splits a chat key; throws for a source whose chats cannot switch model and effort. */
function switchableChat(chatKey: string): {
  source: 'codex' | 'claude';
  nativeId: string;
} {
  const [source, nativeId = ''] = chatKey.split(':');
  if (source !== 'codex' && source !== 'claude')
    throw new Error('Model and effort cannot be changed for this chat');
  return { source, nativeId };
}

/** Reads the provider's stored settings for one chat without a full source read. */
export async function readChatSettings(
  config: CentralConfig,
  chatKey: string,
): Promise<StoredChatSettings> {
  const { source, nativeId } = switchableChat(chatKey);
  if (source === 'claude') return readClaudeSettings(config, nativeId);
  const settings = readCodexSettings(config).get(nativeId);
  if (!settings) throw new Error('Chat not found');
  return settings;
}

/**
 * Throws unless the provider's catalog offers the model and level the chat
 * would run with, counting a stored value where none is chosen. A stored level
 * is not held against a model that declares no levels. A stored model the
 * catalog does not list has unknown levels; a level chosen alone then only has
 * to exist in the catalog. Returns the choice with a model alias replaced by
 * the full id, which is what the provider stores.
 */
export async function validateChatSettings(
  config: CentralConfig,
  chatKey: string,
  settings: ChatSettings,
): Promise<ChatSettings> {
  const { source } = switchableChat(chatKey);
  const stored = await readChatSettings(config, chatKey);
  const catalog = await readProviderCatalog(config, source);
  const model = settings.model || stored.model;
  const listed = findModel(catalog.models, model);
  if (!settings.model && !listed) {
    if (
      !catalog.models.some((entry) =>
        entry.efforts.includes(settings.effort ?? ''),
      )
    )
      throw new Error('Model or effort unavailable');
    return settings;
  }
  const kept = listed?.efforts.length ? stored.effort : null;
  resolveProviderChoice(catalog, {
    model: listed?.id ?? model ?? undefined,
    effort: settings.effort || kept || undefined,
  });
  return settings.model && listed?.resolvesTo
    ? { ...settings, model: listed.resolvesTo }
    : settings;
}

/** Bridge arguments that switch a Codex thread with the message's own turn. */
export function codexTurnArguments({ model, effort }: ChatSettings): string[] {
  return [
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--thinking', effort] : []),
  ];
}
