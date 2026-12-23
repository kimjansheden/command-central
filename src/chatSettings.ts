import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { findSessionFile } from '../chat-core/main/sources/claude/transcriptPage';
import { createNodeReadOnlyFs } from '../chat-core/main/sources/fs';
import { daybreakFor, findModel } from '../shared/modelCatalog';
import type { CentralConfig } from './config';
import { daybreakArguments } from './daybreak';
import { readProviderCatalog, resolveProviderChoice } from './providerCatalog';
import { choiceUnavailable, daybreakUnavailable } from './refused';

/** A reply's requested model, reasoning level and Daybreak choice; an omitted value keeps the chat's own. */
export type ChatSettings = {
  model?: string | undefined;
  effort?: string | undefined;
  daybreak?: boolean | undefined;
};

/** What the provider has stored for the chat's next turn; null when it records none. */
export type StoredChatSettings = {
  model: string | null;
  effort: string | null;
  /** Absent for a chat in which the provider follows no Daybreak choice. */
  daybreak?: boolean | null;
};

export function hasChatSettings(settings: ChatSettings): boolean {
  return Boolean(
    settings.model || settings.effort || settings.daybreak !== undefined,
  );
}

/** Codex follows a Daybreak choice only in a chat that its user started. */
function codexDaybreak(
  row: Record<string, unknown>,
): Pick<StoredChatSettings, 'daybreak'> {
  const { daybreak_enabled: saved, thread_source: source } = row;
  if (saved === undefined || (source !== null && source !== 'user')) return {};
  return { daybreak: saved === null ? null : Boolean(saved) };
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
    // A Codex version without the choice has no such column.
    const daybreak = db
      .prepare('PRAGMA table_info(threads)')
      .all()
      .some((column) => column['name'] === 'daybreak_enabled');
    return new Map(
      db
        .prepare(
          `SELECT id, model, reasoning_effort${daybreak ? ', thread_source, daybreak_enabled' : ''} FROM threads`,
        )
        .all()
        .map((row) => [
          String(row['id']),
          {
            model: text(row['model']),
            effort: text(row['reasoning_effort']),
            ...codexDaybreak(row),
          },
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
 * to exist in the catalog. Daybreak can only be turned on with a listed model
 * that offers it. Returns the choice with a model alias replaced by the full
 * id, which is what the provider stores, and with Daybreak off when the chat
 * has it on and gets a model without it.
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
  if (
    settings.daybreak !== undefined &&
    (stored.daybreak === undefined || (settings.daybreak && !listed?.daybreak))
  )
    throw daybreakUnavailable();
  if (!settings.model && !listed) {
    if (
      settings.effort &&
      !catalog.models.some((entry) =>
        entry.efforts.includes(settings.effort ?? ''),
      )
    )
      throw choiceUnavailable();
    return settings;
  }
  if (settings.model || settings.effort) {
    const kept = listed?.efforts.length ? stored.effort : null;
    resolveProviderChoice(catalog, {
      model: listed?.id ?? model ?? undefined,
      effort: settings.effort || kept || undefined,
    });
  }
  return {
    ...settings,
    ...(settings.model && listed?.resolvesTo
      ? { model: listed.resolvesTo }
      : {}),
    daybreak: daybreakFor(listed, stored.daybreak, settings.daybreak),
  };
}

/** Bridge arguments that switch a Codex thread with the message's own turn. */
export function codexTurnArguments({
  model,
  effort,
  daybreak,
}: ChatSettings): string[] {
  return [
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--thinking', effort] : []),
    ...daybreakArguments(daybreak),
  ];
}
