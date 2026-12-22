import type {
  RawChat,
  SourceReadResult,
  ChatSourceId,
} from '../chat-core/shared/contracts.ts';
import { deriveStatus } from '../chat-core/main/domain/status.ts';
import { createDeepLinkBuilder } from '../chat-core/main/actions/deepLinks.ts';
import type { CentralConfig, CentralGroup } from './config';
import type { Snapshot } from '../types';
import { chatProvider } from '../shared/provider';

/** Keeps source labels intact and folds line breaks only for single-line presentation. */
export function centralLabel(value: string): string {
  return value.replace(/[\r\n\t]+/gu, ' ').trim();
}

/** Builds a validated provider link independently of source availability and collection mutations. */
export function centralChatLink(
  source: ChatSourceId,
  nativeId: string,
): string | null {
  const links = createDeepLinkBuilder({
    isExistingDirectory: () => false,
    knownProjectFolders: () => [],
  });
  const link = links.openChat(source, nativeId);
  return link.ok ? link.link : null;
}

/** Projects come from the source's project map or canonical cwd; title similarity implies no relation. */
function centralChat(
  chat: RawChat,
  result: Extract<SourceReadResult, { ok: true }>,
  now: number,
) {
  const status = deriveStatus({
    signals: chat.signals,
    touchedAtMs: chat.touchedAtMs,
    nowMs: now,
    health: { state: 'ok', lastSuccessAtMs: result.readAtMs },
  });
  return {
    key: chat.key,
    source: chat.source,
    nativeId: chat.nativeId,
    ...(chatProvider(chat.source) === 'claude'
      ? { cliSessionId: chat.cliSessionId ?? null }
      : {}),
    title: centralLabel(chat.title) || 'Namnlös chatt',
    ...(chat.archived ? { archived: true } : {}),
    project: centralLabel(
      result.codexProjects.find((project) => project.id === chat.codexProjectId)
        ?.name ??
        chat.cwd ??
        'Utan projekt',
    ),
    status,
    ...(status === 'limited'
      ? { limitResetsAtMs: chat.signals.limitResetsAtMs ?? null }
      : {}),
    touchedAtMs: chat.touchedAtMs,
    href: centralChatLink(chat.source, chat.nativeId),
  };
}

/** Connected components use explicit parent/child edges only, including cycles and missing ancestors. */
export function relatedChatGroups(
  relations: CentralConfig['relations'],
  visibleKeys: ReadonlySet<string>,
): CentralGroup[] {
  const components: Set<string>[] = [];
  for (const { parent, child } of relations) {
    const matches = components.filter(
      (component) => component.has(parent) || component.has(child),
    );
    const combined = new Set([
      parent,
      child,
      ...matches.flatMap((component) => [...component]),
    ]);
    for (const match of matches)
      components.splice(components.indexOf(match), 1);
    components.push(combined);
  }
  return components
    .map((keys) => {
      const chatKeys = [...keys].filter((key) => visibleKeys.has(key)).sort();
      return {
        id: `related:${chatKeys[0] ?? ''}`,
        name: 'Relaterade chattar',
        chatKeys,
      };
    })
    .filter((group) => group.chatKeys.length > 1)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Emits an allowlisted metadata DTO; source errors contain no local exception or transcript text. */
export function centralSnapshot(
  results: SourceReadResult[],
  groups: CentralGroup[],
  now: number,
): Omit<Snapshot, 'receipts'> {
  return {
    readAtMs: now,
    groups,
    sources: results.map((result) => ({
      source: result.source,
      ok: result.ok,
      readAtMs: result.ok ? result.readAtMs : null,
    })),
    chats: results
      .flatMap((result) =>
        result.ok
          ? result.chats.map((chat) => centralChat(chat, result, now))
          : [],
      )
      .sort(
        (a, b) => b.touchedAtMs - a.touchedAtMs || a.key.localeCompare(b.key),
      ),
  };
}
