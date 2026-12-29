import { extraSource } from '../shared/extraSources';
import { readCodexSettings, type StoredChatSettings } from './chatSettings';
import type { CentralConfig } from './config';
import { centralSnapshot } from './model';
import { centralSources, readCentralSources } from './sources';
import type { OrderOwner } from '../shared/orders';
import { chatProvider } from '../shared/provider';

/** Stored native settings, not proof of a running turn's effective model; empty when they cannot be read. */
function codexOrderSettings(
  config: CentralConfig,
): Map<string, StoredChatSettings> {
  try {
    return readCodexSettings(config);
  } catch {
    return new Map();
  }
}

/** Historical owners remain visible, including archived chats; transport rechecks eligibility at send time. */
export async function orderInventory(config: CentralConfig) {
  const results = await readCentralSources(centralSources(config).all, config);
  const snapshot = centralSnapshot(results, [], Date.now());
  const settings = codexOrderSettings(config);
  const owners: OrderOwner[] = snapshot.chats
    .filter(
      (chat): chat is typeof chat & { source: OrderOwner['source'] } =>
        !extraSource(chat.source),
    )
    .map((chat) => ({
      key: chat.key,
      title: chat.title,
      project: chat.project,
      source: chat.source,
      nativeId: chat.nativeId,
      archived: chat.archived === true,
      model: settings.get(chat.nativeId)?.model ?? null,
      effort: settings.get(chat.nativeId)?.effort ?? null,
      daybreak: settings.get(chat.nativeId)?.daybreak,
      settingsAtMs: Date.now(),
      canOverride: chat.source === 'codex' && !!config.bridgeRoot,
      overrideReason:
        chatProvider(chat.source) === 'claude'
          ? 'Claude kan behålla aktuell modell via bridgen. Native modellbyte är ännu inte verifierat.'
          : 'Codex använder modellvalet för nästa tillämpliga tur. Pågående tur påverkas inte.',
      href: chat.href,
    }));
  return {
    owners,
    chats: snapshot.chats,
    errors: results
      .filter((result) => !result.ok)
      .map((result) => result.source),
  };
}
