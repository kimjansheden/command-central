import { renderThreadUsage } from './threadUsage';
import type {
  Chat,
  ConversationItem,
  ConversationPage,
  Request,
  ToolCall,
  ToolResult,
} from '../types';
import { chatProvider, providerName } from '../shared/provider';
import type { BrowserView } from './render';
import { control, text } from './dom';
import { renderOpenButton } from './openChat';
import { api } from './transport';
import { deliveryLabel } from './delivery';
import { messageTooLong } from './messageLimit';
import { PhoneRefused, showPhoneAccess } from './phoneAccess';
import { renderMarkdown } from './markdown';
import { icon, toolIconName } from './toolIcons';
import { wireSkillPicker } from './skillPicker';
import { enhanceTables } from './messageTables';
import { addCopyButtons, withCopyButton } from './copyBlock';
import {
  imagesWhenOpened,
  imageStrip,
  retryFailedImages,
} from './messageImages';
import {
  chosenFiles,
  setFiles,
  uploadFiles,
  wireAttachments,
} from './attachments';
import {
  chosenSettings,
  clearReaderSettings,
  readerSettingsIssue,
  renderReaderSettings,
} from './readerSettings';
import type { RequestedChoice } from './providerModels';

/**
 * The reading view: one chat's recent messages and the agent's activity
 * between them, paged from its provider store, and a reply box that sends
 * through the same `send` action and delivery receipts as the message panel.
 * While the chat's turn is running and the page is visible, the view asks
 * every few seconds for what changed since its last read.
 */

export const LIVE_INTERVAL_MS = 3000;
/** How long the view keeps reading after a reply, until the chat's turn has started. */
const REPLY_FOLLOW_MS = 60_000;

/** One chat's reply: what is written, and how its last send went. Kept for every chat while the page lives. */
type Draft = {
  /** What was in the reply box when another chat was opened. */
  text: string;
  files: readonly File[];
  replyId: string;
  /** What the last send carried, removed from the reply box once its receipt is read; null when none is pending. */
  sent: { message: string; settings: RequestedChoice } | null;
  /** Why the last send or upload failed, or empty. */
  failure: string;
  /** Upload progress while the reply's files are uploaded, or empty. */
  uploading: string;
};

function newDraft(): Draft {
  return {
    text: '',
    files: [],
    replyId: '',
    sent: null,
    failure: '',
    uploading: '',
  };
}

const drafts = new Map<string, Draft>();

type Reader = {
  chatKey: string;
  /** How many times the view has been opened. */
  opened: number;
  items: ConversationItem[];
  before: string | null;
  after: string | null;
  running: boolean;
  loading: boolean;
  /** Whether the chat has been read since it was opened. */
  read: boolean;
  /** Why the last read failed, or empty. */
  error: string;
  draft: Draft;
  /** Until when the view reads on for the turn a reply starts; 0 when no reply is followed. */
  followUntil: number;
  /** Activity groups and tool calls the reader has expanded. */
  expanded: Set<string>;
  /** Outcomes whose call is not loaded yet, applied when it is. */
  results: Map<string, ToolResult>;
  timer: number | null;
};

const reader: Reader = {
  chatKey: '',
  opened: 0,
  items: [],
  before: null,
  after: null,
  running: false,
  loading: false,
  read: false,
  error: '',
  draft: newDraft(),
  followUntil: 0,
  expanded: new Set(),
  results: new Map(),
  timer: null,
};

/** Reads the dashboard's snapshot again, which holds the delivery receipts. */
let reloadSnapshot: () => Promise<void> = () => Promise.resolve();

/** Reads one page or the changes since a read; reading never sends anything to the chat. */
async function readPage(
  chatKey: string,
  cursor: { before?: string; after?: string } = {},
): Promise<ConversationPage> {
  const response = await api('api/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'dashboard',
    },
    body: JSON.stringify({ action: 'conversation', chatKey, ...cursor }),
  });
  if (!response.ok) throw new Error('Conversation failed');
  return (await response.json()) as ConversationPage;
}

/** Gives every loaded call the outcome recorded for it. */
function applyResults(results: readonly ToolResult[]): void {
  for (const result of results) reader.results.set(result.resultFor, result);
  if (reader.results.size === 0) return;
  reader.items = reader.items.map((item) => {
    const result = item.tool ? reader.results.get(item.id) : undefined;
    if (!result || !item.tool) return item;
    reader.results.delete(item.id);
    return {
      ...item,
      tool: {
        ...item.tool,
        output: result.output,
        status: result.failed ? 'failed' : 'completed',
      },
    };
  });
}

/** Keeps loaded older items and adds the latest page after them, once each. */
function mergeLatest(page: ConversationPage): void {
  const latest = new Set(page.items.map((item) => item.id));
  const older = reader.items.filter((item) => !latest.has(item.id));
  const joined = page.before === null || older.length < reader.items.length;
  // Without an overlap, items may be missing between the two sets: start over.
  if (older.length === 0 || !joined) {
    reader.items = [...page.items];
    reader.before = page.before;
  } else reader.items = [...older, ...page.items];
}

/** Replaces updated items where they are and adds new ones at the end. */
function mergeChanges(page: ConversationPage): void {
  const changed = new Map(page.items.map((item) => [item.id, item]));
  reader.items = reader.items.map((item) => {
    const update = changed.get(item.id);
    changed.delete(item.id);
    return update ?? item;
  });
  reader.items.push(...changed.values());
}

function apply(page: ConversationPage): void {
  if (page.delta) mergeChanges(page);
  else mergeLatest(page);
  applyResults(page.results);
  reader.after = page.after ?? reader.after;
  if (page.running !== null) reader.running = page.running;
}

function stamp(atMs: number | null): string {
  return atMs === null
    ? ''
    : ` · ${new Date(atMs).toLocaleString('sv-SE', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })}`;
}

const TOOL_STATUS: Record<string, string> = {
  running: 'pågår',
  completed: 'klar',
  failed: 'misslyckades',
};

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "3 kommandon, 1 verktygsanrop, 2 tankesteg" for one stretch of activity. */
function activitySummary(items: readonly ConversationItem[]): string {
  const commands = items.filter((item) => item.tool?.name === 'Kommando');
  const files = items.filter((item) => item.tool?.diff);
  const calls = items.filter(
    (item) => item.tool && !commands.includes(item) && !files.includes(item),
  );
  const thoughts = items.filter((item) => item.kind === 'reasoning');
  return [
    commands.length && plural(commands.length, 'kommando', 'kommandon'),
    files.length && plural(files.length, 'filändring', 'filändringar'),
    calls.length && plural(calls.length, 'verktygsanrop', 'verktygsanrop'),
    thoughts.length && plural(thoughts.length, 'tankesteg', 'tankesteg'),
  ]
    .filter(Boolean)
    .join(', ');
}

function disclosure(id: string, summary: HTMLElement): HTMLDetailsElement {
  const details = text('details', '');
  details.dataset.id = id;
  details.open = reader.expanded.has(id);
  details.append(summary);
  return details;
}

/** How one line of a diff is drawn; a patch's `@@`, `***`, `+++ ` and `--- ` lines are headers. */
function diffLineKind(line: string): 'meta' | 'add' | 'del' | 'same' {
  if (/^(@@|\*\*\*|\+\+\+ |--- )/.test(line)) return 'meta';
  return line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'same';
}

/** An edit's line changes, added lines in green and removed lines in red. */
function diffBlock(lines: readonly string[]): HTMLElement {
  const block = text('pre', '');
  block.className = 'reader-diff';
  block.append(
    ...lines.map((line) => {
      const row = text('span', line || ' ');
      row.className = `reader-diff-${diffLineKind(line)}`;
      return row;
    }),
  );
  return block;
}

function toolEntry(item: ConversationItem, tool: ToolCall): HTMLElement {
  const summary = text('summary', '');
  const name = text('strong', tool.name);
  summary.append(
    icon(toolIconName(tool)),
    name,
    text('span', item.text ? ` ${item.text}` : ''),
  );
  const diff = tool.diff ? tool.diff.split('\n') : [];
  for (const kind of ['add', 'del'] as const) {
    const count = diff.filter((line) => diffLineKind(line) === kind).length;
    if (count === 0) continue;
    const badge = text('small', `${kind === 'add' ? '+' : '−'}${count}`);
    badge.className = `reader-diff-count reader-diff-${kind}`;
    summary.append(badge);
  }
  const label = TOOL_STATUS[tool.status ?? ''];
  if (label) {
    const badge = text('small', label);
    badge.className = `reader-tool-status ${tool.status ?? ''}`;
    summary.append(badge);
  }
  const details = disclosure(item.id, summary);
  details.className = 'reader-tool';
  const section = (title: string, body: HTMLElement) => {
    const heading = text('p', title);
    heading.className = 'reader-meta';
    details.append(heading, body);
  };
  // An edit shows its line changes in place of the arguments that hold the same text.
  if (diff.length > 0)
    section('Ändring', withCopyButton(diffBlock(diff), diff.join('\n')));
  else if (tool.input)
    section('Indata', withCopyButton(text('pre', tool.input)));
  if (tool.output) section('Utdata', withCopyButton(text('pre', tool.output)));
  imagesWhenOpened(details, tool.input, tool.output);
  return details;
}

function activityGroup(items: readonly ConversationItem[]): HTMLLIElement {
  const entry = text('li', '');
  entry.className = 'reader-activity';
  const first = items[0];
  const summary = text('summary', '');
  summary.append(
    icon('activity'),
    text(
      'span',
      `Arbetade: ${activitySummary(items)}${stamp(first?.atMs ?? null)}`,
    ),
  );
  const details = disclosure(`g:${first?.id ?? ''}`, summary);
  for (const item of items) {
    if (item.tool) details.append(toolEntry(item, item.tool));
    else {
      const thought = text('p', item.text);
      thought.className = 'reader-reasoning';
      details.append(thought);
    }
  }
  entry.append(details);
  return entry;
}

function messageEntry(item: ConversationItem): HTMLLIElement {
  const entry = text('li', '');
  entry.className = `reader-message ${item.kind}`;
  const meta = text(
    'p',
    `${item.kind === 'user' ? 'Du' : 'Agenten'}${stamp(item.atMs)}`,
  );
  meta.className = 'reader-meta';
  const body = text('div', '');
  body.className = 'reader-text';
  renderMarkdown(body, item.text);
  enhanceTables(body);
  addCopyButtons(body);
  entry.append(meta, body);
  const images = imageStrip(item.text);
  if (images) entry.append(images);
  return entry;
}

/** One list entry: a message, or the activity between two messages. */
type Entry = {
  readonly key: string;
  readonly signature: string;
  readonly build: () => HTMLLIElement;
};

function itemSignature(item: ConversationItem): string {
  return `${item.id}|${item.text.length}|${item.tool?.status ?? ''}|${item.tool?.output.length ?? ''}`;
}

/** Messages stand alone; each stretch of reasoning and tool calls between them is one group. */
function entries(items: readonly ConversationItem[]): Entry[] {
  const result: Entry[] = [];
  let activity: ConversationItem[] = [];
  const flush = () => {
    const group = activity;
    if (group.length > 0)
      result.push({
        key: `g:${group[0]?.id ?? ''}`,
        signature: group.map(itemSignature).join('\n'),
        build: () => activityGroup(group),
      });
    activity = [];
  };
  for (const item of items) {
    if (item.kind === 'user' || item.kind === 'assistant') {
      flush();
      result.push({
        key: item.id,
        signature: itemSignature(item),
        build: () => messageEntry(item),
      });
    } else activity.push(item);
  }
  flush();
  return result;
}

/** What the agent is doing now: its latest reasoning or tool call. */
function currentStep(): string {
  const last = reader.items.at(-1);
  if (!last || (last.kind !== 'reasoning' && last.kind !== 'tool')) return '';
  return last.tool
    ? `${last.tool.name}${last.text ? `: ${last.text}` : ''}`
    : (last.text.split('\n')[0] ?? '');
}

/** Drawn entries by key, so an unchanged entry keeps its element and state. */
let drawn = new Map<string, { signature: string; element: HTMLLIElement }>();

/** Updates only the entries that changed and keeps the reader's place. */
function renderList(list: HTMLElement): void {
  const wanted = entries(reader.items);
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const fromBottom = list.scrollHeight - list.scrollTop;
  const firstKey = list.firstElementChild
    ? [...drawn].find(
        ([, entry]) => entry.element === list.firstElementChild,
      )?.[0]
    : undefined;
  const next = new Map<string, { signature: string; element: HTMLLIElement }>();
  const elements = wanted.map((entry) => {
    const old = drawn.get(entry.key);
    const element =
      old?.signature === entry.signature ? old.element : entry.build();
    next.set(entry.key, { signature: entry.signature, element });
    return element;
  });
  const firstDraw = drawn.size === 0;
  drawn = next;
  let changed = false;
  elements.forEach((element, index) => {
    const current = list.children[index];
    if (current === element) return;
    list.insertBefore(element, current ?? null);
    changed = true;
  });
  while (list.children.length > elements.length) {
    list.lastElementChild?.remove();
    changed = true;
  }
  if (!changed) return;
  // Older items keep the reader's place; new ones follow when already at the end.
  const grewAtTop = firstKey !== undefined && wanted[0]?.key !== firstKey;
  if (grewAtTop && !firstDraw) list.scrollTop = list.scrollHeight - fromBottom;
  else if (atBottom || firstDraw) list.scrollTop = list.scrollHeight;
}

/** Writes only a changed text: assigning even the same text replaces the text node and moves a selection that ends in it. */
function setText(element: HTMLElement, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

/** Whether a mouse or touch selection is open in the reading view, which a redraw of its text would shift or stretch. */
function selectionHeld(dialog: HTMLElement): boolean {
  const active = document.activeElement;
  if (
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLInputElement
  )
    return false;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  return [selection.anchorNode, selection.focusNode].some(
    (node) => node && dialog.contains(node),
  );
}

/** Set while a redraw waits for the selection to be released. */
let redrawPending = false;

/** Redraws the open reading view from the latest snapshot and loaded items. */
export function renderReader(view: BrowserView): void {
  const dialog = control<HTMLDialogElement>('#reader');
  if (!dialog.open) return;
  const chat = view.snapshot?.chats.find((item) => item.key === reader.chatKey);
  renderThreadUsage(chat);
  setText(control('#reader-title'), chat?.title ?? 'Chatten saknas');
  setText(
    control('#reader-source'),
    chat ? `${providerName(chat.source)} · ${chat.project}` : '',
  );
  renderOpenButton(control<HTMLButtonElement>('#reader-open'), chat, view);
  // A selection is left alone: the messages and the live step are drawn once it is released.
  redrawPending = selectionHeld(dialog);
  if (redrawPending) {
    renderReply(view, chat);
    return;
  }
  const older = control<HTMLButtonElement>('#reader-older');
  older.hidden = reader.before === null;
  older.disabled = reader.loading;
  const status = control('#reader-status');
  status.textContent = reader.error
    ? reader.error
    : !reader.read
      ? 'Läser samtalet…'
      : reader.items.length === 0
        ? 'Inga meddelanden att visa ännu.'
        : '';
  status.hidden = !status.textContent;
  control('#reader-live').hidden = !reader.running;
  setText(control('#reader-step'), currentStep());
  renderList(control('#reader-messages'));
  renderReply(view, chat);
}

/** Shows whether this chat accepts a reply and the receipt of its last explicit send. */
function renderReply(view: BrowserView, chat: Chat | undefined): void {
  const reply = control<HTMLTextAreaElement>('#reader-reply');
  const send = control<HTMLButtonElement>('#reader-send');
  const { draft } = reader;
  const receipt = view.snapshot?.receipts.find(
    (item) => item.requestId === draft.replyId,
  );
  const result = receipt?.results.find((item) => item.key === reader.chatKey);
  // A receipt read later, by any snapshot, still clears the sent text; a new draft stays.
  if (receipt && draft.sent !== null && result?.status !== 'sending') {
    if (
      result &&
      ['delivered', 'pending', 'accepted'].includes(result.status)
    ) {
      if (reply.value === draft.sent.message) reply.value = '';
      setFiles([]);
      clearReaderSettings(reader.chatKey, draft.sent.settings);
    }
    draft.sent = null;
    draft.failure = '';
  }
  // A provider can store new settings when a reply is delivered and when a turn starts or ends.
  renderReaderSettings(
    chat,
    `${reader.opened}|${reader.running}|${result?.status ?? ''}`,
    () => renderReader(view),
  );
  const tooLong = messageTooLong(reply.value);
  // An upload is the start of a send, and only one request runs at a time, whichever chat it is for.
  const busy =
    view.busy || [...drafts.values()].some((other) => other.uploading);
  const awaitingSameReply =
    result?.status === 'sending' && draft.sent?.message === reply.value;
  send.disabled =
    busy ||
    awaitingSameReply ||
    !chat ||
    !!chat.replyUnavailableReason ||
    !!readerSettingsIssue() ||
    !!tooLong ||
    (!reply.value.trim() && chosenFiles().length === 0);
  control<HTMLButtonElement>('#reader-attach').disabled =
    busy || !chat || !!chat.replyUnavailableReason;
  setText(send, draft.uploading || (busy ? 'Begäran pågår…' : 'Skicka svar'));
  const lastResult =
    result ??
    (!draft.replyId
      ? view.snapshot?.receipts
          .findLast((item) =>
            item.results.some((entry) => entry.key === reader.chatKey),
          )
          ?.results.find((entry) => entry.key === reader.chatKey)
      : undefined);
  setText(
    control('#reader-receipt'),
    draft.failure ||
      tooLong ||
      (lastResult
        ? `Leveranskvitto: ${deliveryLabel(lastResult)}`
        : draft.replyId
          ? 'Leveranskvitto: Inväntar svar från servern'
          : (chat?.replyUnavailableReason ?? '')),
  );
}

function stopLive(): void {
  if (reader.timer !== null) window.clearTimeout(reader.timer);
  reader.timer = null;
}

/** Whether a reply sent a moment ago still lacks the receipt that settles its delivery. */
function followsUnconfirmedReply(view: BrowserView): boolean {
  if (Date.now() >= reader.followUntil) return false;
  const status = view.snapshot?.receipts
    .find((item) => item.requestId === reader.draft.replyId)
    ?.results.find((item) => item.key === reader.chatKey)?.status;
  return status === undefined || status === 'pending' || status === 'sending';
}

/**
 * Reads again while a turn runs in an open, visible view, and for a while
 * after a reply: a sleeping chat needs some seconds to start its turn.
 * Otherwise the dashboard refresh decides.
 */
function scheduleLive(view: BrowserView): void {
  stopLive();
  if (
    (reader.running || Date.now() < reader.followUntil) &&
    !document.hidden &&
    control<HTMLDialogElement>('#reader').open
  )
    reader.timer = window.setTimeout(
      () => void load(view, true),
      LIVE_INTERVAL_MS,
    );
}

/** Reads the latest page, or only the changes since the last read. */
async function load(view: BrowserView, changes: boolean): Promise<void> {
  const chatKey = reader.chatKey;
  stopLive();
  reader.loading = true;
  renderReader(view);
  try {
    const page = await readPage(
      chatKey,
      changes && reader.after ? { after: reader.after } : {},
    );
    if (chatKey !== reader.chatKey) return;
    apply(page);
    reader.read = true;
    reader.error = '';
    // A delivery receipt can arrive before the provider records the reply.
    if (followsUnconfirmedReply(view)) void reloadSnapshot();
  } catch {
    if (chatKey === reader.chatKey)
      reader.error =
        'Kunde inte läsa samtalet. Tidigare visade meddelanden behålls.';
  } finally {
    if (chatKey === reader.chatKey) {
      reader.loading = false;
      renderReader(view);
      scheduleLive(view);
    }
  }
}

async function loadOlder(view: BrowserView): Promise<void> {
  const { chatKey, before } = reader;
  if (!before || reader.loading) return;
  reader.loading = true;
  renderReader(view);
  try {
    const page = await readPage(chatKey, { before });
    if (chatKey !== reader.chatKey) return;
    const known = new Set(reader.items.map((item) => item.id));
    reader.items = [
      ...page.items.filter((item) => !known.has(item.id)),
      ...reader.items,
    ];
    reader.before = page.before;
    applyResults(page.results);
    reader.error = '';
  } catch {
    if (chatKey === reader.chatKey)
      reader.error = 'Kunde inte läsa äldre meddelanden. Försök igen.';
  } finally {
    if (chatKey === reader.chatKey) {
      reader.loading = false;
      renderReader(view);
    }
  }
}

/** Re-reads the latest page of an open reading view during the dashboard's refresh. */
export function refreshReader(view: BrowserView): void {
  if (
    control<HTMLDialogElement>('#reader').open &&
    !reader.loading &&
    reader.timer === null
  )
    void load(view, false);
}

/** Puts the open chat's reply away and takes out the reply of the chat that is opened. */
function switchDraft(chatKey: string): void {
  const reply = control<HTMLTextAreaElement>('#reader-reply');
  const { draft } = reader;
  draft.text = reply.value;
  draft.files = chosenFiles();
  // A settled reply is found among the chat's receipts, where a later one may have followed it.
  if (draft.sent === null) draft.replyId = '';
  reader.draft = drafts.get(chatKey) ?? newDraft();
  drafts.set(chatKey, reader.draft);
  reply.value = reader.draft.text;
  setFiles(reader.draft.files);
}

/** Redraws after the reply was edited: it is a new reply, so how the last one failed no longer applies. */
function replyEdited(view: BrowserView): void {
  if (reader.draft.failure)
    Object.assign(reader.draft, { failure: '', replyId: '', sent: null });
  renderReader(view);
}

export function wireReader(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
  reload: () => Promise<void>,
): void {
  reloadSnapshot = reload;
  const dialog = control<HTMLDialogElement>('#reader');
  const reply = control<HTMLTextAreaElement>('#reader-reply');
  document.addEventListener('click', (event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-action="read"]')
        : null;
    const key = target?.dataset.key;
    if (!key) return;
    if (key !== reader.chatKey) {
      switchDraft(key);
      Object.assign(reader, {
        chatKey: key,
        items: [],
        before: null,
        after: null,
        running: false,
        read: false,
        error: '',
        followUntil: 0,
        expanded: new Set(),
        results: new Map(),
      });
      drawn = new Map();
      control('#reader-messages').replaceChildren();
    }
    retryFailedImages(control('#reader-messages'));
    reader.opened += 1;
    dialog.showModal();
    void load(view, false);
  });
  // Expanded groups and calls stay expanded when an entry is rebuilt.
  control('#reader-messages').addEventListener(
    'toggle',
    (event) => {
      const details = event.target;
      if (!(details instanceof HTMLDetailsElement) || !details.dataset.id)
        return;
      if (details.open) reader.expanded.add(details.dataset.id);
      else reader.expanded.delete(details.dataset.id);
    },
    true,
  );
  dialog.addEventListener('close', stopLive);
  // What arrived while text was selected is drawn as soon as the selection is released.
  document.addEventListener('selectionchange', () => {
    if (redrawPending && dialog.open && !selectionHeld(dialog))
      renderReader(view);
  });
  // A hidden page stops following the chat and catches up when shown again.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLive();
    else if (dialog.open && reader.running && !reader.loading)
      void load(view, true);
  });
  control<HTMLButtonElement>('#reader-close').onclick = () => dialog.close();
  control<HTMLButtonElement>('#reader-older').onclick = () =>
    void loadOlder(view);
  reply.oninput = () => replyEdited(view);
  wireSkillPicker(
    reply,
    () => {
      const chat = view.snapshot?.chats.find(
        (chat) => chat.key === reader.chatKey,
      );
      return chat && chatProvider(chat.source);
    },
    () => replyEdited(view),
  );
  // This click is the only path to a reply. Enter in the textarea stays a newline.
  wireAttachments(() => replyEdited(view));
  control<HTMLButtonElement>('#reader-send').onclick = async () => {
    const message = reply.value;
    const files = chosenFiles();
    if (!message.trim() && files.length === 0) return;
    // Another chat can be opened during the upload and the send, so everything the reply needs is taken now.
    const { chatKey, draft } = reader;
    const settings = chosenSettings(chatKey);
    Object.assign(draft, { replyId: '', sent: null, failure: '' });
    let attachments: string[] = [];
    try {
      attachments = await uploadFiles(files, (done, total) => {
        draft.uploading = `Laddar upp fil ${done + 1} av ${total}…`;
        renderReader(view);
      });
    } catch (error) {
      const refused = error instanceof PhoneRefused;
      draft.failure = `${refused ? error.message : 'Filerna kunde inte laddas upp.'} Inget skickades.`;
      if (refused) showPhoneAccess();
      return;
    } finally {
      draft.uploading = '';
      renderReader(view);
    }
    const requestId = crypto.randomUUID();
    Object.assign(draft, { replyId: requestId, sent: { message, settings } });
    await act({
      action: 'send',
      requestId,
      chatKeys: [chatKey],
      message,
      ...(attachments.length ? { attachments } : {}),
      ...settings,
    });
    if (!view.snapshot?.receipts.some((item) => item.requestId === requestId))
      // The dashboard is still busy only when it was already doing something else.
      draft.failure = view.busy
        ? 'En annan begäran pågick. Inget skickades. Skicka svaret igen.'
        : view.notice ||
          'Svaret kunde inte bekräftas. Läs samtalet innan du skickar igen.';
    // What follows is about the open chat, which may be another one by now.
    if (draft !== reader.draft) return;
    reader.followUntil = Date.now() + REPLY_FOLLOW_MS;
    renderReader(view);
    void load(view, true);
  };
}
