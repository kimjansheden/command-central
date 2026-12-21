export const THINKING_SOURCE = 'https://aistudio.google.com/docs/thinking';

/** Reads the provider's Markdown capability table by column names, without embedding model ids or level lists. */
export function parseThinkingLevels(markdown) {
  const rows = markdown
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('|'));
  let modelIndex = -1;
  let levelsIndex = -1;
  const levels = new Map();
  for (const row of rows) {
    const cells = row
      .trim()
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.replace(/[`*]/g, '').trim());
    if (cells.includes('Model') && cells.includes('Levels Supported')) {
      modelIndex = cells.indexOf('Model');
      levelsIndex = cells.indexOf('Levels Supported');
      continue;
    }
    const model = cells[modelIndex];
    const choices = cells[levelsIndex]?.split(',').map((level) => level.trim());
    if (
      model?.startsWith('gemini-') &&
      choices?.every((level) => /^[a-z][a-z0-9_-]*$/.test(level))
    )
      levels.set(model, choices);
  }
  if (!levels.size)
    throw new Error('Gemini thinking capability table unavailable');
  return levels;
}

/** Loads current public capabilities; failure is surfaced instead of inventing effort choices. */
export async function readThinkingLevels() {
  const response = await fetch(THINKING_SOURCE, {
    headers: { Accept: 'text/markdown' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Gemini thinking metadata unavailable');
  return parseThinkingLevels(await response.text());
}

/** Only exposes level controls when the installed CLI actually uses thinkingLevel for this chat model. */
export function geminiEfforts(service, id, levels) {
  const config = service.getResolvedConfig({ model: id, isChatModel: true });
  return typeof config.generateContentConfig?.thinkingConfig?.thinkingLevel ===
    'string'
    ? (levels.get(id) ?? [])
    : [];
}
