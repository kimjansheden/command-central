import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { CentralConfig } from './config';
import { centralSnapshot } from './model';
import { centralSources, readCentralSources } from './sources';
import type { OrderOwner } from '../shared/orders';

/** Reads stored native settings, not proof of a running turn's effective model. */
export function codexOrderSettings(
  config: CentralConfig,
): Map<string, { model: string | null; effort: string | null }> {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path.join(config.codexHome, 'state_5.sqlite'), {
      readOnly: true,
    });
    return new Map(
      db
        .prepare('SELECT id, model, reasoning_effort FROM threads')
        .all()
        .map((row) => [
          String(row['id']),
          {
            model: typeof row['model'] === 'string' ? row['model'] : null,
            effort:
              typeof row['reasoning_effort'] === 'string'
                ? row['reasoning_effort']
                : null,
          },
        ]),
    );
  } catch {
    return new Map();
  } finally {
    db?.close();
  }
}

/** Historical owners remain visible, including archived chats; transport rechecks eligibility at send time. */
export async function orderInventory(config: CentralConfig) {
  const sources = centralSources(config);
  const results = await readCentralSources(
    [sources.codex, sources.claude],
    config,
  );
  const snapshot = centralSnapshot(results, [], Date.now());
  const settings = codexOrderSettings(config);
  const owners: OrderOwner[] = snapshot.chats.map((chat) => ({
    key: chat.key,
    title: chat.title,
    project: chat.project,
    source: chat.source,
    nativeId: chat.nativeId,
    archived: chat.archived === true,
    model: settings.get(chat.nativeId)?.model ?? null,
    effort: settings.get(chat.nativeId)?.effort ?? null,
    settingsAtMs: Date.now(),
    canOverride:
      chat.source === 'codex' &&
      !!config.bridgeRoot &&
      !!config.codexCallerThreadId,
    overrideReason:
      chat.source === 'claude'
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
