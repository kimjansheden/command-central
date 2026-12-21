import { atom, read, update } from 'claude-code';
import type { EngineInterface, PluginOptions } from 'claude-code';
import type { Request } from '../types';
import { initialView, isSnapshot, mergeSnapshot } from '../shared/view';

// The engine's source scanner requires a literal atom reference in each stateful module.
const view = atom(
  { plugin: 'command-central', key: 'view' } as const,
  initialView,
);

/** Calls the optional HTTP client by argv; all data and actions belong to the standalone server. */
export async function backend(
  $: EngineInterface,
  options: PluginOptions,
  request: Request,
): Promise<unknown> {
  const root = options.repoRoot;
  const config = options.configFile;
  if (
    typeof root !== 'string' ||
    !root ||
    typeof config !== 'string' ||
    !config
  )
    throw new Error('Configure repoRoot and configFile');
  const result = await $.process.run(
    [
      String(options.node ?? 'node'),
      `${root}/scripts/web-request.mjs`,
      '--config',
      config,
    ],
    {
      cwd: root,
      stdin: JSON.stringify(request),
      timeoutMs: request.action === 'send' ? 600000 : 120000,
    },
  );
  if (result.exitCode !== 0 || result.isStdoutTruncated)
    throw new Error('Backend failed');
  return JSON.parse(result.stdout) as unknown;
}

/** User actions and refreshes serialize in this panel; failures retain the draft and last snapshot. */
export async function perform(
  $: EngineInterface,
  options: PluginOptions,
  request: Request,
): Promise<void> {
  let claimed = false;
  await update($, view, (current) => {
    claimed = !current.busy;
    return claimed ? { ...current, busy: true } : current;
  });
  if (!claimed) return;
  try {
    const response = await backend($, options, request);
    const snapshot = isSnapshot(response)
      ? response
      : await backend($, options, { action: 'snapshot' });
    if (!isSnapshot(snapshot)) throw new Error('Invalid metadata response');
    await update($, view, (current) => ({
      ...current,
      snapshot: mergeSnapshot(current.snapshot, snapshot),
      notice: '',
      busy: false,
    }));
  } catch {
    await update($, view, (current) => ({
      ...current,
      notice:
        'Webbservern kunde inte nås eller begäran misslyckades. Starta Command Central och försök uppdatera. Ingen automatisk omsändning görs.',
      busy: false,
    }));
  }
}

/** Timer callbacks read live state, and never refresh a closed panel or send a message. */
export async function refreshOpenPanel(
  $: EngineInterface,
  options: PluginOptions,
): Promise<void> {
  if ((await read($, view)).open)
    await perform($, options, { action: 'snapshot' });
}
