import { text } from './dom';

/**
 * A copy button above a block of preformatted text in the reading view, so a
 * whole code block, command or tool output is copied with one tap instead of
 * a text selection.
 */

const RESET_MS = 2000;

/**
 * Writes `value` to the clipboard. A page that is not a secure context, such
 * as the dashboard opened from a phone over the local network, has no
 * `navigator.clipboard`, so it falls back to a hidden textarea inside
 * `scope` (a modal dialog makes everything outside itself inert).
 */
async function writeClipboard(value: string, scope: Element): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    scope.append(area);
    try {
      area.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

/** Wraps `block` with a copy button; `value` overrides the block's own text when it is drawn differently. */
export function withCopyButton(
  block: HTMLElement,
  value?: string,
): HTMLElement {
  const wrapper = text('div', '');
  wrapper.className = 'copy-block';
  const button = text('button', 'Kopiera');
  button.type = 'button';
  button.className = 'copy-block-button';
  button.setAttribute('aria-live', 'polite');
  let reset: number | undefined;
  button.onclick = async () => {
    const ok = await writeClipboard(value ?? block.textContent ?? '', wrapper);
    button.textContent = ok ? 'Kopierat' : 'Kunde inte kopiera';
    window.clearTimeout(reset);
    reset = window.setTimeout(() => {
      button.textContent = 'Kopiera';
    }, RESET_MS);
  };
  wrapper.append(button, block);
  return wrapper;
}

/** Gives every code block in a rendered Markdown message a copy button. */
export function addCopyButtons(root: HTMLElement): void {
  for (const block of root.querySelectorAll('pre')) {
    // Wrapping moves the block, so keep its place with a marker first.
    const place = document.createComment('');
    block.replaceWith(place);
    place.replaceWith(withCopyButton(block));
  }
}
