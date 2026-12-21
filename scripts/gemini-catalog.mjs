// Read installed model choices and Google's documented thinking levels without starting a session.
import { installedGemini, findGeminiModule } from './lib/gemini-cli.mjs';
import { readThinkingLevels, geminiEfforts } from './lib/gemini-levels.mjs';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const { entry, manifest, library } = await installedGemini();
const definitions = library.DEFAULT_MODEL_CONFIGS.modelDefinitions;
const service = new library.ModelConfigService(library.DEFAULT_MODEL_CONFIGS);
let levels = new Map();
let error;
try {
  levels = await readThinkingLevels();
} catch {
  error =
    'Geminis thinking-nivåer kunde inte hämtas från Google. Modellistan kan användas med providerns standard.';
}
const models = Object.entries(definitions)
  .filter(([, definition]) => definition.isVisible === true)
  .map(([id]) => ({
    id,
    label: id,
    efforts: geminiEfforts(service, id, levels),
  }));
let defaultModel;
try {
  const settingsApi = await import(
    pathToFileURL(
      await findGeminiModule(entry, ['loadSettings', 'USER_SETTINGS_PATH']),
    ).href
  );
  const folder = process.argv.includes('--project-default')
    ? process.cwd()
    : os.homedir();
  const settings = settingsApi.loadSettings(folder);
  if (process.argv.includes('--trust-project')) settings.setTrusted(true);
  if (!settings.errors.some((problem) => problem.severity === 'error')) {
    const override = process.argv.indexOf('--default-model');
    const configured =
      (override < 0 ? undefined : process.argv[override + 1]) ||
      settings.merged.model?.name ||
      library.DEFAULT_GEMINI_MODEL;
    if (models.some((model) => model.id === configured))
      defaultModel = configured;
  }
} catch {
  /* An unresolved native default stays explicit in clients; model choices remain available. */
}
console.log(
  JSON.stringify({
    models,
    source: `Gemini CLI ${manifest.version} · registrerade modeller · Google thinking-metadata`,
    fetchedAtMs: Date.now(),
    ...(defaultModel ? { defaultModel } : {}),
    ...(error ? { error } : {}),
  }),
);
