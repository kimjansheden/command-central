import type { Chat, Request } from '../types';
import type { BrowserView } from './render';
import { control, text } from './dom';
import { tagId } from '../shared/tags';
import { parseTagQuery } from '../shared/tagQuery';

/** Picks black or white text from sRGB luminance so arbitrary selected backgrounds remain readable. */
function paintTag(element: HTMLElement, color?: string): void {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return;
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance =
    channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  element.style.backgroundColor = color;
  element.style.color = luminance > 0.179 ? '#000000' : '#ffffff';
  element.style.borderColor = color;
}

/** Clears only committed drafts after a successful server response; concurrent edits stay intact. */
export function completeTagEdit(view: BrowserView, request: Request): void {
  if (request.action === 'create-tag') {
    view.selectedTags = [
      ...new Set([...view.selectedTags, tagId(request.name)]),
    ];
    const input = control<HTMLInputElement>('#new-tag');
    if (tagId(input.value) === tagId(request.name)) input.value = '';
  }
  if (request.action === 'tag-chats' && request.mode === 'add')
    for (const key of request.chatKeys)
      if (
        request.tags.some(
          (name) => tagId(name) === tagId(view.tagDrafts[key] ?? ''),
        )
      )
        delete view.tagDrafts[key];
}

/** Renders saved tags and an autocomplete editor without changing chat or family selection. */
export function chatTagCell(
  view: BrowserView,
  chat: Chat,
): HTMLTableCellElement {
  const cell = text('td', '');
  cell.className = 'chat-tags';
  const catalog = new Map(
    (view.snapshot?.tags ?? []).map((name) => [tagId(name), name]),
  );
  for (const id of view.snapshot?.chatTags?.[chat.key] ?? []) {
    const chip = text('span', catalog.get(id) ?? id);
    chip.className = 'tag-chip';
    paintTag(chip, view.snapshot?.tagColors?.[id]);
    const remove = text('button', '×');
    remove.type = 'button';
    remove.className = 'remove-tag';
    remove.dataset.action = 'remove-tag';
    remove.dataset.key = chat.key;
    remove.dataset.tag = catalog.get(id) ?? id;
    remove.setAttribute(
      'aria-label',
      `Ta bort taggen ${catalog.get(id) ?? id} från ${chat.title}`,
    );
    remove.disabled = view.busy;
    chip.append(remove);
    cell.append(chip);
  }
  const input = text('input', '');
  input.className = 'chat-tag-input';
  input.setAttribute('list', 'known-tags');
  input.placeholder = '+ Tagg';
  input.maxLength = 60;
  input.setAttribute('aria-label', `Tagga ${chat.title}`);
  input.dataset.action = 'tag-input';
  input.dataset.key = chat.key;
  input.value = view.tagDrafts[chat.key] ?? '';
  input.disabled = view.busy;
  cell.append(input);
  return cell;
}

/** The right-hand catalog is shared server metadata; checking tags only prepares an explicit add/remove action. */
export function renderTagManager(view: BrowserView): void {
  // Replacing a focused color input can dismiss its native chooser during polling.
  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement &&
    active.type === 'color' &&
    control('#tag-list').contains(active)
  )
    return;
  const tags = [...(view.snapshot?.tags ?? [])].sort((a, b) =>
    a.localeCompare(b, 'sv'),
  );
  control<HTMLDataListElement>('#known-tags').replaceChildren(
    ...tags.map((name) => new Option(name, name)),
  );
  control('#tag-list').replaceChildren(
    ...tags.map((name) => {
      const row = text('div', '');
      row.className = 'tag-catalog-row';
      const label = text('label', '');
      label.className = 'tag-choice';
      const checkbox = text('input', '');
      checkbox.type = 'checkbox';
      checkbox.dataset.action = 'tag-choice';
      checkbox.dataset.tag = tagId(name);
      checkbox.checked = view.selectedTags.includes(tagId(name));
      checkbox.disabled = view.busy;
      const count = Object.values(view.snapshot?.chatTags ?? {}).filter((ids) =>
        ids.includes(tagId(name)),
      ).length;
      const chip = text('span', name);
      chip.className = 'tag-chip';
      paintTag(chip, view.snapshot?.tagColors?.[tagId(name)]);
      label.append(checkbox, chip, text('small', String(count)));
      const color = text('input', '');
      color.type = 'color';
      color.className = 'tag-color-picker';
      color.dataset.action = 'tag-color';
      color.dataset.colorTag = name;
      color.setAttribute('aria-label', `Färg för ${name}`);
      color.value = view.snapshot?.tagColors?.[tagId(name)] ?? '#243c53';
      color.disabled = view.busy;
      row.append(label, color);
      return row;
    }),
  );
  control('#tag-empty').hidden = tags.length > 0;
  control('#tag-targets').textContent =
    `${view.selected.length} chattar · ${view.selectedTags.length} taggar valda`;
  for (const selector of ['#apply-tags', '#remove-tags'])
    control<HTMLButtonElement>(selector).disabled =
      view.busy || !view.selected.length || !view.selectedTags.length;
  control<HTMLButtonElement>('#create-tag').disabled = view.busy;
  const error = control('#tag-filter-error');
  error.textContent = view.tagError;
  error.hidden = !view.tagError;
  control('#tag-query').setAttribute('aria-invalid', String(!!view.tagError));
}

/** Tag creation, per-row edits and bulk assignment all use the same explicit server action. */
export function wireTags(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
  render: () => void,
): void {
  control<HTMLFormElement>('#tag-form').onsubmit = (event) => {
    event.preventDefault();
    const name = control<HTMLInputElement>('#new-tag').value.trim();
    if (name) void act({ action: 'create-tag', name });
  };
  for (const [selector, mode] of [
    ['#apply-tags', 'add'],
    ['#remove-tags', 'remove'],
  ] as const)
    control<HTMLButtonElement>(selector).onclick = () => {
      void act({
        action: 'tag-chats',
        mode,
        chatKeys: [...view.selected],
        tags: (view.snapshot?.tags ?? []).filter((name) =>
          view.selectedTags.includes(tagId(name)),
        ),
      });
    };
  document.addEventListener('change', (event) => {
    const input = event.target;
    if (
      input instanceof HTMLInputElement &&
      input.dataset.action === 'tag-color'
    ) {
      void act({
        action: 'set-tag-color',
        name: input.dataset.colorTag!,
        color: input.value,
      });
      return;
    }
    if (
      !(input instanceof HTMLInputElement) ||
      input.dataset.action !== 'tag-choice'
    )
      return;
    const id = input.dataset.tag!;
    view.selectedTags = input.checked
      ? [...new Set([...view.selectedTags, id])]
      : view.selectedTags.filter((tag) => tag !== id);
    render();
  });
  wireInlineTags(view, act);
  control<HTMLInputElement>('#tag-query').oninput = (event) => {
    try {
      view.tagQuery = parseTagQuery((event.target as HTMLInputElement).value);
      view.tagError = '';
    } catch (error) {
      view.tagError = `${(error as Error).message} Visar det senaste giltiga filtret.`;
    }
    view.page = 0;
    render();
  };
}

/** Inline editors retain unsaved names across metadata rendering and commit on Enter. */
function wireInlineTags(
  view: BrowserView,
  act: (request: Request) => Promise<void>,
): void {
  document.addEventListener('input', (event) => {
    const input = event.target;
    if (
      input instanceof HTMLInputElement &&
      input.dataset.action === 'tag-input'
    )
      view.tagDrafts[input.dataset.key!] = input.value;
  });
  document.addEventListener('keydown', (event) => {
    const input = event.target;
    if (
      !(input instanceof HTMLInputElement) ||
      input.dataset.action !== 'tag-input' ||
      event.key !== 'Enter' ||
      event.isComposing ||
      event.repeat
    )
      return;
    event.preventDefault();
    if (input.value.trim())
      void act({
        action: 'tag-chats',
        mode: 'add',
        chatKeys: [input.dataset.key!],
        tags: [input.value.trim()],
      });
  });
  document.addEventListener('click', (event) => {
    const button =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-action="remove-tag"]')
        : null;
    if (button)
      void act({
        action: 'tag-chats',
        mode: 'remove',
        chatKeys: [button.dataset.key!],
        tags: [button.dataset.tag!],
      });
  });
}
