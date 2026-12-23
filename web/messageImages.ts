import { imagePaths } from '../shared/imagePaths';
import { text } from './dom';
import { postJson } from './transport';

/**
 * Pictures in the reading view. A message or tool call names an image by path
 * on the computer (an attached file, a screenshot the agent made); the server
 * returns the file as base64 and the view draws it under the text. Each path
 * is read once per page load; one that failed is read again when a chat is opened.
 */

type ImageReply = { name: string; mime: string; data: string };
type Loaded = { src: string; name: string } | { failure: string };

const loaded = new Map<string, Promise<Loaded>>();
/** The paths whose read failed since a chat was last opened. */
const failed = new Set<string>();

function fileName(file: string): string {
  return file.split('\\').at(-1) ?? file;
}

async function read(file: string): Promise<Loaded> {
  try {
    const response = await postJson(
      'api/action',
      { action: 'image', path: file },
      { 'X-Command-Central-Client': 'dashboard' },
    );
    if (!response.ok)
      return { failure: 'Bilden kunde inte läsas, eller finns inte kvar.' };
    const image = (await response.json()) as ImageReply;
    return {
      src: `data:${image.mime};base64,${image.data}`,
      name: image.name,
    };
  } catch {
    return { failure: 'Bilden kunde inte hämtas.' };
  }
}

function figure(file: string): HTMLElement {
  const item = text('figure', '');
  item.className = 'reader-image';
  const note = text('p', `Läser ${fileName(file)}…`);
  note.className = 'reader-meta';
  item.append(note);
  let result = loaded.get(file);
  if (!result) {
    result = read(file);
    loaded.set(file, result);
  }
  void result.then((outcome) => {
    if ('failure' in outcome) {
      failed.add(file);
      item.dataset.failed = file;
      note.textContent = `${fileName(file)}: ${outcome.failure}`;
      return;
    }
    const list = item.closest('.reader-messages');
    const atBottom =
      !!list && list.scrollHeight - list.scrollTop - list.clientHeight < 400;
    const image = document.createElement('img');
    image.alt = outcome.name;
    image.title = 'Klicka för att förstora eller förminska';
    image.onclick = () => image.classList.toggle('expanded');
    // The picture adds height after the list was placed, so follow it down.
    image.onload = () => {
      if (list && atBottom) list.scrollTop = list.scrollHeight;
    };
    image.src = outcome.src;
    const caption = text('figcaption', outcome.name);
    caption.className = 'reader-meta';
    item.replaceChildren(image, caption);
  });
  return item;
}

/** Asks again for the pictures that could not be read, those shown in `list` right away. */
export function retryFailedImages(list: HTMLElement): void {
  for (const file of failed) loaded.delete(file);
  failed.clear();
  for (const item of list.querySelectorAll<HTMLElement>('[data-failed]'))
    item.replaceWith(figure(item.dataset.failed ?? ''));
}

/** The pictures named in `sources`, or null when they name none. */
export function imageStrip(...sources: readonly string[]): HTMLElement | null {
  const paths = imagePaths(sources.join('\n'));
  if (paths.length === 0) return null;
  const strip = text('div', '');
  strip.className = 'reader-images';
  strip.append(...paths.map(figure));
  return strip;
}

/** Adds the pictures named in `sources` to `details` the first time it is opened. */
export function imagesWhenOpened(
  details: HTMLDetailsElement,
  ...sources: readonly string[]
): void {
  if (imagePaths(sources.join('\n')).length === 0) return;
  const show = () => {
    const strip = imageStrip(...sources);
    if (strip) details.append(strip);
  };
  if (details.open) show();
  else details.addEventListener('toggle', show, { once: true });
}
