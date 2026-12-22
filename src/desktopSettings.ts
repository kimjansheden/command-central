import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { readChatSettings, type ChatSettings } from './chatSettings';
import type { CentralConfig } from './config';
import { centralProcess } from './transport';

/** Why a Claude Desktop chat was not switched, shown to the operator with the blocked reply. */
export const DESKTOP_SETTINGS_REASONS = {
  noSkills:
    'skillsRoot är inte inställd, så modell och effort kunde inte bytas i Claude Desktop.',
  noOperator:
    'Ingen operatörschatt i Claude Desktop är vald, så modell och effort kunde inte bytas.',
  operatorNotLoaded:
    'Operatörschatten i Claude Desktop är inte öppen, så modell och effort kunde inte bytas.',
  requestFailed:
    'Begäran till operatörschatten i Claude Desktop misslyckades, så bytet av modell och effort är inte bekräftat.',
  notApplied:
    'Claude Desktop visade inte den valda modellen och nivån i tid. Kontrollera chatten innan du skickar igen.',
} as const;

const OperatorFile = z.object({ sessionId: z.uuid() });

/** The Desktop chat chosen to run the app's session tools; null when none is usably recorded. */
async function desktopOperator(config: CentralConfig): Promise<string | null> {
  const file =
    config.desktopOperatorFile ??
    path.join(os.homedir(), '.command-chain', 'desktop-operator.json');
  try {
    return OperatorFile.parse(JSON.parse(await readFile(file, 'utf8')))
      .sessionId;
  } catch {
    return null;
  }
}

/** True once Desktop's session record holds every chosen value; an unreadable record holds none. */
async function holdsSettings(
  config: CentralConfig,
  chatKey: string,
  settings: ChatSettings,
): Promise<boolean> {
  const stored = await readChatSettings(config, chatKey).catch(() => null);
  return (
    !!stored &&
    (!settings.model || stored.model === settings.model) &&
    (!settings.effort || stored.effort === settings.effort)
  );
}

/**
 * Only the app can switch a Desktop chat, through session tools that exist
 * inside one of its own turns. This asks the operator chat to call them and
 * waits for Desktop's session record to hold the values, `waitMs` in all, since
 * the caller holds the central lock. Returns null once it does, otherwise why
 * not; the caller then sends nothing. Never throws.
 */
export async function applyDesktopSettings(
  config: CentralConfig,
  chatKey: string,
  settings: ChatSettings,
  { run = centralProcess, waitMs = 60000, pollMs = 1000 } = {},
): Promise<string | null> {
  if (await holdsSettings(config, chatKey, settings)) return null;
  if (!config.skillsRoot) return DESKTOP_SETTINGS_REASONS.noSkills;
  const operator = await desktopOperator(config);
  if (!operator) return DESKTOP_SETTINGS_REASONS.noOperator;
  const deadline = Date.now() + waitMs;
  try {
    const stdout = await run(
      [
        process.execPath,
        path.join(
          config.skillsRoot,
          'claude-desktop-session-launcher/scripts/request_desktop_settings.mjs',
        ),
        '--operator',
        operator,
        '--session',
        chatKey.replace(/^claude:(local_)?/, ''),
        ...(settings.model ? ['--model', settings.model] : []),
        ...(settings.effort ? ['--effort', settings.effort] : []),
        '--timeout',
        // Half of the wait is left for the values to appear.
        String(Math.ceil(waitMs / 2000)),
      ],
      waitMs,
    );
    const { status } = z
      .object({ status: z.string() })
      .parse(JSON.parse(stdout));
    if (status === 'operator-not-loaded')
      return DESKTOP_SETTINGS_REASONS.operatorNotLoaded;
  } catch {
    return DESKTOP_SETTINGS_REASONS.requestFailed;
  }
  while (!(await holdsSettings(config, chatKey, settings))) {
    if (Date.now() >= deadline) return DESKTOP_SETTINGS_REASONS.notApplied;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return null;
}
