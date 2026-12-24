import type { Chat } from '../types';
import { control } from './dom';
import {
  fetchCatalog,
  NO_CHOICE,
  type Choice,
  readChoice as readControls,
  renderChoices,
  requestedChoice,
  validateChoices,
  type Catalog,
  type ChoiceBase,
  type ChoiceControls,
  type RequestedChoice,
} from './providerModels';
import { postJson } from './transport';

/**
 * The reading view's choice of model, reasoning level and Daybreak. An empty choice keeps
 * what the chat's provider has stored. Until the provider's catalog and the
 * stored values are read, and when they cannot be, nothing can be chosen and a
 * reply is sent as usual.
 */

type Stored = {
  model: string | null;
  effort: string | null;
  /** Absent for a chat in which no Daybreak choice is followed. */
  daybreak?: boolean | null;
};

const LOADING = 'Hämtar modeller…';

const state = {
  /** The chat the controls describe; empty when it cannot switch. */
  chatKey: '',
  /** The moment the stored values were last asked for, see `renderReaderSettings`. */
  moment: '',
  /** What the controls are drawn from; null until read for this chat. */
  shown: null as { catalog: Catalog; stored: Stored } | null,
  issue: '',
};

/** What was chosen for each chat's reply when its controls were last given to another chat. */
const waiting = new Map<string, Choice>();

const isShown = (chatKey: string) => state.chatKey === chatKey && !!state.shown;

/** The choice made for a chat's next reply, whether or not its controls show it. */
function choiceFor(chatKey: string): Choice {
  return isShown(chatKey)
    ? readControls(controls())
    : (waiting.get(chatKey) ?? NO_CHOICE);
}

/** Each provider's catalog, read once per page; a failed read is asked for again. */
const catalogs = new Map<string, Promise<Catalog>>();

function catalogFor(provider: string): Promise<Catalog> {
  const known = catalogs.get(provider);
  if (known) return known;
  const reading = fetchCatalog(provider).then((catalog) => {
    if (catalog.error) throw new Error(catalog.error);
    return catalog;
  });
  catalogs.set(provider, reading);
  reading.catch(() => catalogs.delete(provider));
  return reading;
}

async function storedSettings(chatKey: string): Promise<Stored> {
  const response = await postJson(
    'api/action',
    { action: 'chat-settings', chatKey },
    { 'X-Command-Central-Client': 'dashboard' },
  );
  if (!response.ok) throw new Error('Settings unavailable');
  return (await response.json()) as Stored;
}

function keepCurrent({ model, effort, daybreak }: Stored): ChoiceBase {
  const keep = (value: string | null | undefined) =>
    value ? `Behåll nuvarande (${value})` : 'Behåll nuvarande';
  return {
    model: model ?? undefined,
    effort: effort ?? undefined,
    modelOption: (label) => keep(label ?? model),
    effortOption: keep(effort),
    daybreak: daybreak ?? undefined,
    daybreakOption:
      daybreak === undefined
        ? undefined
        : keep(daybreak === null ? null : daybreak ? 'på' : 'av'),
    resolved: (level, label) => `${level} används med ${label}.`,
    // An app can name its models differently from the catalog, so a level is not refused for that.
    unknownModel: '',
  };
}

function controls(): ChoiceControls {
  return {
    model: control('#reader-model'),
    effort: control('#reader-effort'),
    daybreak: control('#reader-daybreak'),
    hint: control('#reader-settings-status'),
  };
}

function say(message: string): void {
  const { hint } = controls();
  hint.textContent = message;
  hint.hidden = !message;
}

function validate(): void {
  if (!state.shown) return;
  const { catalog, stored } = state.shown;
  state.issue = validateChoices(catalog, controls(), keepCurrent(stored));
}

/** Empties and locks the controls for another chat, whose values are read next; the last chat's choice waits for it. */
function startChoice(chatKey: string): void {
  waiting.set(state.chatKey, choiceFor(state.chatKey));
  // A reply with a choice is not sent before the controls show it.
  const issue = Object.values(choiceFor(chatKey)).some(Boolean) ? LOADING : '';
  Object.assign(state, { chatKey, moment: '', shown: null, issue });
  control('#reader-settings').hidden = !chatKey;
  const choice = controls();
  renderChoices(
    { models: [], source: '', fetchedAtMs: 0 },
    NO_CHOICE,
    choice,
    keepCurrent({ model: null, effort: null }),
  );
  choice.model.disabled = true;
  say(chatKey ? LOADING : '');
}

/** Draws what the chat's provider offers and has stored; a choice being made is kept. */
async function readChoice(chat: Chat, changed: () => void): Promise<void> {
  const { chatKey, moment } = state;
  const current = () => state.chatKey === chatKey && state.moment === moment;
  try {
    const [catalog, stored] = await Promise.all([
      catalogFor(chat.source),
      storedSettings(chatKey),
    ]);
    if (!current()) return;
    const { shown } = state;
    // Redrawing the same options would close a list the operator has open.
    if (
      shown?.catalog === catalog &&
      shown.stored.model === stored.model &&
      shown.stored.effort === stored.effort &&
      shown.stored.daybreak === stored.daybreak
    )
      return;
    const chosen = choiceFor(chatKey);
    state.shown = { catalog, stored };
    const choice = controls();
    renderChoices(catalog, chosen, choice, keepCurrent(stored));
    choice.model.disabled = false;
    validate();
    changed();
  } catch {
    // A later failed read leaves the values already shown.
    if (!current() || state.shown) return;
    state.issue = '';
    say('Modellerna kunde inte hämtas. Chatten behåller sin modell och nivå.');
    changed();
  }
}

/**
 * Shows the choice for a Codex or Claude Desktop chat and hides it for others.
 * The stored values are read again when `moment` changes. `changed` runs when
 * the choice or what it is checked against has changed.
 */
export function renderReaderSettings(
  chat: Chat | undefined,
  moment: string,
  changed: () => void,
): void {
  const switchable = chat?.source === 'codex' || chat?.source === 'claude';
  const chatKey = switchable ? chat.key : '';
  if (state.chatKey !== chatKey) startChoice(chatKey);
  if (!switchable || state.moment === moment) return;
  state.moment = moment;
  const { model, effort, daybreak } = controls();
  model.onchange =
    effort.onchange =
    daybreak.onchange =
      () => {
        validate();
        changed();
      };
  void readChoice(chat, changed);
}

/** Why a reply cannot be sent with the current choice; empty when it can. */
export function readerSettingsIssue(): string {
  return state.issue;
}

/** The choice to send with a chat's reply: what its controls show. An empty select sends nothing. */
export function chosenSettings(chatKey: string): RequestedChoice {
  return requestedChoice(isShown(chatKey) ? choiceFor(chatKey) : NO_CHOICE);
}

/** Empties what a chat's sent reply carried; a choice made for the next reply stays. */
export function clearReaderSettings(
  chatKey: string,
  sent: RequestedChoice,
): void {
  const left = { ...choiceFor(chatKey) };
  const next = requestedChoice(left);
  for (const key of ['model', 'effort', 'daybreak'] as const)
    if (next[key] === sent[key]) left[key] = '';
  if (!isShown(chatKey)) {
    waiting.set(chatKey, left);
    return;
  }
  const choice = controls();
  for (const key of ['model', 'effort', 'daybreak'] as const)
    choice[key].value = left[key];
  validate();
}
