import { extraSource } from '../shared/extraSources';
import { api } from './transport';
import { control } from './dom';
import {
  daybreakFor,
  findModel,
  type CatalogModel,
} from '../shared/modelCatalog';
import { isFullPath } from '../shared/fullPath';

type Model = CatalogModel & {
  label: string;
  efforts: string[];
  daybreak?: boolean;
};
export type Catalog = {
  models: Model[];
  source: string;
  fetchedAtMs: number;
  defaultModel?: string;
  error?: string;
};

/** The selects and the line that explains their combination. */
export type ChoiceControls = {
  model: HTMLSelectElement;
  effort: HTMLSelectElement;
  /** Shown only where a Daybreak choice can be made. */
  daybreak: HTMLSelectElement;
  hint: HTMLElement;
};

/** What is chosen; an empty value stands for what `ChoiceBase` says. */
export type Choice = { model: string; effort: string; daybreak: string };
export const NO_CHOICE: Choice = { model: '', effort: '', daybreak: '' };

export function readChoice({
  model,
  effort,
  daybreak,
}: ChoiceControls): Choice {
  return {
    model: model.value,
    effort: effort.value,
    daybreak: daybreak.value,
  };
}

/** The choice as a request carries it, without what is left as it is. */
export type RequestedChoice = {
  model?: string;
  effort?: string;
  daybreak?: boolean;
};
export function requestedChoice(choice: Choice): RequestedChoice {
  return {
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.effort ? { effort: choice.effort } : {}),
    ...(choice.daybreak ? { daybreak: choice.daybreak === ON } : {}),
  };
}
const ON = 'on';
const OFF = 'off';

/** What an empty choice stands for, and how it is worded. */
export type ChoiceBase = {
  /** The model used when none is chosen, when known. */
  model?: string | undefined;
  /** The level a chosen model must also offer when no level is chosen. */
  effort?: string | undefined;
  /** Text of the empty model option, given the base model's label when the catalog lists it. */
  modelOption: (label: string | undefined) => string;
  effortOption: string;
  /** The chat's own Daybreak choice, when it has made one. */
  daybreak?: boolean | undefined;
  /** Text of the empty Daybreak option; absent where no choice is followed. */
  daybreakOption?: string | undefined;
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
    daybreakOption: 'Providerns standard',
    resolved: (level, label) =>
      `${level} används med standardmodellen ${label}.`,
    unknownModel:
      'Standardmodellen kunde inte fastställas. Välj en kompatibel modell eller providerns standardnivå.',
  };
}

/** Offers Daybreak where the provider has it with some model, and otherwise hides it with its label. */
function renderDaybreak(
  catalog: Catalog,
  chosen: string,
  daybreak: HTMLSelectElement,
  option: string | undefined,
): void {
  const offered =
    option !== undefined && catalog.models.some((entry) => entry.daybreak);
  daybreak.replaceChildren(
    new Option(option ?? '', ''),
    ...(offered ? [new Option('På', ON), new Option('Av', OFF)] : []),
  );
  daybreak.value = offered ? chosen : '';
  for (const element of [daybreak, ...daybreak.labels])
    element.hidden = !offered;
}

/** Preserves the requested choices and exposes the provider-wide union so any selector can be used first. */
export function renderChoices(
  catalog: Catalog,
  chosen: Choice,
  { model, effort, daybreak }: ChoiceControls,
  base: ChoiceBase,
): void {
  const { model: modelId, effort: level } = chosen;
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
  renderDaybreak(catalog, chosen.daybreak, daybreak, base.daybreakOption);
}

/** Computes the correction needed for explicit choices or what an empty choice stands for. */
function choiceIssue(
  catalog: Catalog,
  { model, effort: level, daybreak }: Choice,
  base: ChoiceBase,
): string {
  const selected = findModel(catalog.models, model || base.model);
  if (model && !selected)
    return 'Den valda modellen finns inte i katalogen. Välj en tillgänglig modell.';
  if (daybreak === ON && !selected?.daybreak)
    return selected
      ? `${selected.label} har inte Daybreak. Välj en annan modell eller stäng av Daybreak.`
      : 'Välj en modell som har Daybreak.';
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

/** Why a model cannot be chosen together with the other choices; empty when it can. */
function modelConflict(
  entry: Catalog['models'][number] | undefined,
  { effort, daybreak }: Choice,
): string {
  if (effort && !entry?.efforts.includes(effort))
    return `stöder inte ${effort}`;
  if (daybreak === ON && !entry?.daybreak) return 'saknar Daybreak';
  return '';
}

/** Says what follows from a possible choice without having been chosen; empty when nothing does. */
function choiceEffect(
  catalog: Catalog,
  choice: Choice,
  base: ChoiceBase,
): string {
  const selected = findModel(catalog.models, choice.model || base.model);
  if (!selected) return '';
  return [
    !choice.model && choice.effort
      ? base.resolved(choice.effort, selected.label)
      : '',
    !choice.daybreak && daybreakFor(selected, base.daybreak) === false
      ? `Daybreak stängs av, eftersom ${selected.label} inte har det.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Explains incompatible combinations without discarding any choice; the model an empty choice
 * stands for is shown explicitly. Returns the needed correction, empty when there is none.
 */
export function validateChoices(
  catalog: Catalog,
  controls: ChoiceControls,
  base: ChoiceBase,
): string {
  const { model, hint } = controls;
  const choice = readChoice(controls);
  const issue = choiceIssue(catalog, choice, base);
  for (const option of model.options) {
    if (!option.value) continue;
    const entry = catalog.models.find((item) => item.id === option.value);
    const conflict = modelConflict(entry, choice);
    option.disabled = !!conflict;
    if (entry)
      option.text = conflict ? `${entry.label} (${conflict})` : entry.label;
  }
  model.setCustomValidity(issue);
  hint.textContent = issue || choiceEffect(catalog, choice, base);
  hint.hidden = !hint.textContent;
  return issue;
}

/**
 * Reads a catalog for a provider and, when given, a project's folder. A name in place of the folder is
 * left out, because the server refuses it. Malformed responses cannot enable an explicit choice.
 */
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
      folder: isFullPath(folder) ? folder.trim() : undefined,
    }),
  });
  if (!response.ok) throw new Error('Catalog unavailable');
  const result = (await response.json()) as Catalog;
  if (!Array.isArray(result.models)) throw new Error('Catalog unavailable');
  return result;
}

/** What a catalog that could not be fetched leaves: no models, so the provider's defaults. */
const UNFETCHED: Catalog = {
  models: [],
  source: '',
  fetchedAtMs: 0,
  error: 'Modellkatalogen kunde inte hämtas. Providerns standard kan användas.',
};

/** Reads the models when the form opens and when what decides them changes; the choices made are kept. */
export function wireProviderModels(): () => Promise<void> {
  let generation = 0;
  let loadedProvider = '';
  let catalog = UNFETCHED;
  const provider = control<HTMLSelectElement>('#new-provider');
  const folder = control<HTMLInputElement>('#new-folder');
  const controls: ChoiceControls = {
    model: control('#new-model'),
    effort: control('#new-effort'),
    daybreak: control('#new-daybreak'),
    hint: control('#model-choice-status'),
  };
  const { model, effort, daybreak } = controls;
  const submit = control<HTMLButtonElement>('#submit-create');
  const status = control('#model-status');
  const validate = () => {
    submit.disabled = !!validateChoices(
      catalog,
      controls,
      providerDefault(catalog),
    );
  };
  model.onchange = effort.onchange = daybreak.onchange = validate;
  const load = async () => {
    const current = ++generation;
    const requestedProvider = provider.value;
    if (extraSource(requestedProvider)) {
      loadedProvider = requestedProvider;
      catalog = UNFETCHED;
      for (const field of [model, effort, daybreak]) {
        if (!field) continue;
        field.value = '';
        field.setCustomValidity('');
        field.disabled = true;
      }
      if (daybreak) {
        daybreak.hidden = true;
        const label = document.querySelector<HTMLLabelElement>(
          'label[for=new-daybreak]',
        );
        if (label) label.hidden = true;
      }
      controls.hint.textContent = '';
      status.textContent =
        requestedProvider === 'grok-bot'
          ? 'Skickar till en kopplad standardrutin i molnet. Mappen används bara lokalt.'
          : 'Startar via CLI med klientens standardmodell och nivå.';
      submit.disabled = false;
      return;
    }
    const chosen = readChoice(controls);
    if (loadedProvider !== requestedProvider)
      chosen.model = chosen.daybreak = '';
    model.disabled =
      effort.disabled =
      daybreak.disabled =
      submit.disabled =
        true;
    status.textContent = 'Hämtar modeller…';
    const read = await fetchCatalog(requestedProvider, folder.value).catch(
      () => UNFETCHED,
    );
    if (current !== generation) return;
    // Models read earlier for the provider still stand, and with them a choice already made.
    const kept =
      !read.models.length &&
      loadedProvider === requestedProvider &&
      catalog.models.length > 0;
    if (!kept) catalog = read;
    status.textContent = kept
      ? 'Modellkatalogen kunde inte hämtas igen. Modellerna från förra läsningen visas.'
      : (read.error ??
        `${read.source} · ${read.models.length} modeller · ${new Date(read.fetchedAtMs).toLocaleString('sv-SE')}`);
    loadedProvider = requestedProvider;
    renderChoices(catalog, chosen, controls, providerDefault(catalog));
    model.disabled = daybreak.disabled = false;
    validate();
  };
  provider.onchange = () => {
    void load();
  };
  folder.onchange = () => {
    // Only for Gemini does a project decide the models; without any, reading is tried again.
    if (provider.value === 'gemini' || !catalog.models.length) void load();
  };
  return load;
}
