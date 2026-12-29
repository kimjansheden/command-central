import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { extraNames, type ExtraSource } from '../shared/extraSources';
import type { CentralConfig } from './config';
import { providerConsole, providerRun } from './providerConsole';

export function providerStarts(config: CentralConfig): ExtraSource[] {
  if (!config.providerHome || !config.skillsRoot) return [];
  const dir = path.join(config.skillsRoot, 'agent-channel-bridge/scripts');
  if (!existsSync(path.join(dir, 'mailbox_send.mjs'))) return [];
  return (Object.keys(extraNames) as ExtraSource[]).filter((source) =>
    existsSync(
      path.join(
        dir,
        source === 'grok-bot' ? 'grok_bot.py' : 'provider_turn.mjs',
      ),
    ),
  );
}

type Start = {
  requestId: string;
  folder: string;
  title?: string;
  prompt: string;
};
export async function launchExtra(
  config: CentralConfig,
  source: ExtraSource,
  request: Start,
) {
  const id = request.requestId;
  await providerConsole(config.skillsRoot, {
    action: 'provider-console',
    operation: 'send',
    provider: source,
    id,
    folder: request.folder,
    text: request.prompt,
  });
  let current = providerRun(id);
  if (!current || current.provider !== source)
    throw Error('Startkvitto saknas');
  const deadline = Date.now() + 12000;
  while (
    !current.session &&
    current.state === 'running' &&
    Date.now() < deadline
  ) {
    await pause(100);
    current = providerRun(id) ?? current;
  }
  const { session, state } = current;
  if (
    !session ||
    !['running', 'replied', 'accepted', 'acknowledged', 'mismatch'].includes(
      state,
    )
  ) {
    const note =
      state === 'setup-required'
        ? 'Koppla en personlig Grok Bot-rutin i Agentverktyg på datorn.'
        : state === 'login-required'
          ? 'Logga in i ' + extraNames[source] + ' på datorn.'
          : state === 'unavailable'
            ? 'Klienten för ' + extraNames[source] + ' saknas på datorn.'
            : 'Starten är obekräftad. Kontrollera historiken innan du försöker igen.';
    return { state: 'indeterminate' as const, note };
  }
  return {
    state: 'created' as const,
    chat: {
      source,
      key: source + ':' + session,
      nativeId: session,
      title: request.title || extraNames[source] + ' · ' + session.slice(0, 8),
      project: request.folder,
      status: state === 'running' ? 'working' : 'idle',
      touchedAtMs: Date.now(),
      href: null,
    },
    note:
      source === 'grok-bot'
        ? 'Uppdrag till befintlig molnrutin. Kontrollera svaret i brygghistoriken.'
        : state === 'running'
          ? 'Sessionen har startat. Svaret kan dröja.'
          : undefined,
  };
}
