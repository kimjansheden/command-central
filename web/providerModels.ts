import { api } from './transport';
import { control } from './dom';

type Model = { id: string; label: string; efforts: string[] };
type Catalog = {
  models: Model[];
  source: string;
  fetchedAtMs: number;
  defaultModel?: string;
  error?: string;
};

/** Preserves the requested level and exposes the provider-wide union so either selector can be used first. */
function renderChoices(catalog: Catalog, modelId: string, level: string): void {
  const model = control<HTMLSelectElement>('#new-model');
  const defaultModel = catalog.models.find(
    (entry) => entry.id === catalog.defaultModel,
  );
  model.replaceChildren(
    new Option(
      defaultModel
        ? `Providerns standard (${defaultModel.label})`
        : 'Providerns standard',
      '',
    ),
    ...catalog.models.map((entry) => new Option(entry.label, entry.id)),
  );
  if (modelId && !catalog.models.some((entry) => entry.id === modelId))
    model.append(new Option(`Vald modell (${modelId})`, modelId));
  model.value = modelId;
  const levels = [...new Set(catalog.models.flatMap((entry) => entry.efforts))];
  const effort = control<HTMLSelectElement>('#new-effort');
  effort.replaceChildren(
    new Option('Providerns standard', ''),
    ...levels.map((value) => new Option(value, value)),
  );
  if (level && !levels.includes(level))
    effort.append(new Option(`${level} (saknar stöd)`, level));
  effort.value = level;
  effort.disabled = !levels.length && !level;
}

/** Computes the correction needed for explicit choices or the currently declared provider default. */
function choiceIssue(catalog: Catalog, model: string, level: string): string {
  const selected = catalog.models.find(
    (entry) => entry.id === (model || catalog.defaultModel),
  );
  if (model && !selected)
    return 'Den valda modellen finns inte i katalogen. Välj en tillgänglig modell.';
  if (!level) return '';
  if (!catalog.models.some((entry) => entry.efforts.includes(level)))
    return `Ingen modell i katalogen stöder ${level}. Välj en annan nivå eller provider.`;
  if (!selected)
    return 'Standardmodellen kunde inte fastställas. Välj en kompatibel modell eller providerns standardnivå.';
  if (!selected.efforts.includes(level))
    return `${selected.label} stöder inte ${level}. Välj en kompatibel modell eller en annan nivå.`;
  return '';
}

/** Explains incompatible combinations without discarding either choice; the resolved default is shown explicitly. */
function validateChoices(catalog: Catalog): void {
  const model = control<HTMLSelectElement>('#new-model');
  const effort = control<HTMLSelectElement>('#new-effort');
  const selected = catalog.models.find(
    (entry) => entry.id === (model.value || catalog.defaultModel),
  );
  const issue = choiceIssue(catalog, model.value, effort.value);
  for (const option of model.options) {
    const entry = catalog.models.find((item) => item.id === option.value);
    option.disabled =
      !!option.value &&
      !!effort.value &&
      !entry?.efforts.includes(effort.value);
  }
  model.setCustomValidity(issue);
  control<HTMLButtonElement>('#submit-create').disabled = !!issue;
  const hint = control('#model-choice-status');
  hint.textContent =
    issue ||
    (!model.value && effort.value && selected
      ? `${effort.value} används med standardmodellen ${selected.label}.`
      : '');
  hint.hidden = !hint.textContent;
}

/** Reads a catalog for the selected provider/project; malformed responses cannot enable an explicit choice. */
async function fetchCatalog(
  provider: string,
  folder: string,
): Promise<Catalog> {
  const response = await api('api/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'dashboard',
    },
    body: JSON.stringify({
      action: 'provider-models',
      provider,
      folder: folder || undefined,
    }),
  });
  if (!response.ok) throw new Error('Catalog unavailable');
  const result = (await response.json()) as Catalog;
  if (!Array.isArray(result.models)) throw new Error('Catalog unavailable');
  return result;
}

/** Refreshes provider/project metadata while retaining selection intent and ignoring superseded responses. */
export function wireProviderModels(): () => Promise<void> {
  let generation = 0;
  let loadedProvider = '';
  let catalog: Catalog = { models: [], source: '', fetchedAtMs: 0 };
  const provider = control<HTMLSelectElement>('#new-provider');
  const model = control<HTMLSelectElement>('#new-model');
  const effort = control<HTMLSelectElement>('#new-effort');
  const status = control('#model-status');
  model.onchange = effort.onchange = () => validateChoices(catalog);
  const load = async () => {
    const current = ++generation;
    const requestedProvider = provider.value;
    const selectedModel =
      loadedProvider === requestedProvider ? model.value : '';
    const selectedEffort = effort.value;
    model.disabled =
      effort.disabled =
      control<HTMLButtonElement>('#submit-create').disabled =
        true;
    status.textContent = 'Hämtar modeller…';
    try {
      const result = await fetchCatalog(
        requestedProvider,
        control<HTMLInputElement>('#new-folder').value.trim(),
      );
      if (current !== generation) return;
      catalog = result;
      status.textContent =
        catalog.error ??
        `${catalog.source} · ${catalog.models.length} modeller · ${new Date(catalog.fetchedAtMs).toLocaleString('sv-SE')}`;
    } catch {
      if (current !== generation) return;
      catalog = { models: [], source: '', fetchedAtMs: 0 };
      status.textContent =
        'Modellkatalogen kunde inte hämtas. Providerns standard kan användas.';
    } finally {
      if (current === generation) {
        loadedProvider = requestedProvider;
        renderChoices(catalog, selectedModel, selectedEffort);
        model.disabled = false;
        validateChoices(catalog);
      }
    }
  };
  provider.onchange = control<HTMLInputElement>('#new-folder').onchange =
    () => {
      void load();
    };
  return load;
}
