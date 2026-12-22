import { api } from './transport';
import { control } from './dom';
import { findModel, type CatalogModel } from '../shared/modelCatalog';

type Model = CatalogModel & { label: string; efforts: string[] };
export type Catalog = {
  models: Model[];
  source: string;
  fetchedAtMs: number;
  defaultModel?: string;
  error?: string;
};

/** The two selects and the line that explains their combination. */
export type ChoiceControls = {
  model: HTMLSelectElement;
  effort: HTMLSelectElement;
  hint: HTMLElement;
};

/** What an empty choice stands for, and how it is worded. */
export type ChoiceBase = {
  /** The model used when none is chosen, when known. */
  model?: string | undefined;
  /** The level a chosen model must also offer when no level is chosen. */
  effort?: string | undefined;
  /** Text of the empty model option, given the base model's label when the catalog lists it. */
  modelOption: (label: string | undefined) => string;
  effortOption: string;
  /** Said when a level is chosen alone and applies to the base model. */
  resolved: (level: string, label: string) => string;
  /** Why a level cannot be chosen alone when the catalog lacks the base model; empty allows it. */
  unknownModel: string;
};

/** For a chat to be created, an empty choice is the provider's declared default. */
function providerDefault(catalog: Catalog): ChoiceBase {
  return {
    model: catalog.defaultModel,
    modelOption: (label) =>
      label ? `Providerns standard (${label})` : 'Providerns standard',
    effortOption: 'Providerns standard',
    resolved: (level, label) =>
      `${level} används med standardmodellen ${label}.`,
    unknownModel:
      'Standardmodellen kunde inte fastställas. Välj en kompatibel modell eller providerns standardnivå.',
  };
}

/** Preserves the requested level and exposes the provider-wide union so either selector can be used first. */
export function renderChoices(
  catalog: Catalog,
  modelId: string,
  level: string,
  { model, effort }: ChoiceControls,
  base: ChoiceBase,
): void {
  const baseModel = findModel(catalog.models, base.model);
  model.replaceChildren(
    new Option(base.modelOption(baseModel?.label), ''),
    ...catalog.models.map((entry) => new Option(entry.label, entry.id)),
  );
  if (modelId && !catalog.models.some((entry) => entry.id === modelId))
    model.append(new Option(`Vald modell (${modelId})`, modelId));
  model.value = modelId;
  const levels = [...new Set(catalog.models.flatMap((entry) => entry.efforts))];
  effort.replaceChildren(
    new Option(base.effortOption, ''),
    ...levels.map((value) => new Option(value, value)),
  );
  if (level && !levels.includes(level))
    effort.append(new Option(`${level} (saknar stöd)`, level));
  effort.value = level;
  effort.disabled = !levels.length && !level;
}

/** Computes the correction needed for explicit choices or what an empty choice stands for. */
function choiceIssue(
  catalog: Catalog,
  model: string,
  level: string,
  base: ChoiceBase,
): string {
  const selected = findModel(catalog.models, model || base.model);
  if (model && !selected)
    return 'Den valda modellen finns inte i katalogen. Välj en tillgänglig modell.';
  // A model without declared levels has none that a kept level could conflict with.
  const wanted =
    level || (model && selected?.efforts.length ? base.effort : '');
  if (!wanted) return '';
  if (level && !catalog.models.some((entry) => entry.efforts.includes(level)))
    return `Ingen modell i katalogen stöder ${level}. Välj en annan nivå eller provider.`;
  if (!selected) return base.unknownModel;
  if (!selected.efforts.includes(wanted))
    return `${selected.label} stöder inte ${wanted}. Välj en kompatibel modell eller en annan nivå.`;
  return '';
}

/**
 * Explains incompatible combinations without discarding either choice; the model an empty choice
 * stands for is shown explicitly. Returns the needed correction, empty when there is none.
 */
export function validateChoices(
  catalog: Catalog,
  { model, effort, hint }: ChoiceControls,
  base: ChoiceBase,
): string {
  const selected = findModel(catalog.models, model.value || base.model);
  const issue = choiceIssue(catalog, model.value, effort.value, base);
  for (const option of model.options) {
    const entry = catalog.models.find((item) => item.id === option.value);
    option.disabled =
      !!option.value &&
      !!effort.value &&
      !entry?.efforts.includes(effort.value);
  }
  model.setCustomValidity(issue);
  hint.textContent =
    issue ||
    (!model.value && effort.value && selected
      ? base.resolved(effort.value, selected.label)
      : '');
  hint.hidden = !hint.textContent;
  return issue;
}

/** Reads a catalog for a provider and, when given, a project; malformed responses cannot enable an explicit choice. */
export async function fetchCatalog(
  provider: string,
  folder = '',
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
  const controls: ChoiceControls = {
    model: control('#new-model'),
    effort: control('#new-effort'),
    hint: control('#model-choice-status'),
  };
  const { model, effort } = controls;
  const submit = control<HTMLButtonElement>('#submit-create');
  const status = control('#model-status');
  const validate = () => {
    submit.disabled = !!validateChoices(
      catalog,
      controls,
      providerDefault(catalog),
    );
  };
  model.onchange = effort.onchange = validate;
  const load = async () => {
    const current = ++generation;
    const requestedProvider = provider.value;
    const selectedModel =
      loadedProvider === requestedProvider ? model.value : '';
    const selectedEffort = effort.value;
    model.disabled = effort.disabled = submit.disabled = true;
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
        renderChoices(
          catalog,
          selectedModel,
          selectedEffort,
          controls,
          providerDefault(catalog),
        );
        model.disabled = false;
        validate();
      }
    }
  };
  provider.onchange = control<HTMLInputElement>('#new-folder').onchange =
    () => {
      void load();
    };
  return load;
}
