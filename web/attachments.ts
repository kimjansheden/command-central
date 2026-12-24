import { control, text } from './dom';
import { entranceRefusal, PhoneRefused } from './phoneAccess';
import { postJson } from './transport';

/**
 * Files chosen for the reply to the open chat. Each file is uploaded on its own
 * before the reply is sent, and the reply carries the ids the server returns. A
 * reply's files stay chosen until its delivery receipt is read, like its text.
 */

/** The largest file the server accepts, decoded; it matches `MAX_ATTACHMENT_BYTES`. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 10;

let chosen: readonly File[] = [];
let notice = '';

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

export function chosenFiles(): readonly File[] {
  return chosen;
}

/** Replaces the chosen files, as when another chat's reply is taken up. */
export function setFiles(files: readonly File[]): void {
  chosen = files;
  notice = '';
  renderFiles();
}

/** Draws the chosen files with a remove button each, and any refusal. */
export function renderFiles(): void {
  const list = control('#reader-attachments');
  list.replaceChildren(
    ...chosen.map((file, index) => {
      const item = text('li', `${file.name} · ${size(file.size)}`);
      const remove = text('button', '×');
      remove.type = 'button';
      remove.className = 'reader-attachment-remove';
      remove.setAttribute('aria-label', `Ta bort ${file.name}`);
      remove.onclick = () => {
        chosen = chosen.filter((_, other) => other !== index);
        renderFiles();
        list.dispatchEvent(new Event('input', { bubbles: true }));
      };
      item.append(remove);
      return item;
    }),
  );
  list.hidden = chosen.length === 0;
  const status = control('#reader-attachment-notice');
  status.textContent = notice;
  status.hidden = !notice;
}

/** Adds files from the picker; too large files and files beyond the limit are refused. */
function add(files: readonly File[]): void {
  const refused: string[] = [];
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES)
      refused.push(`${file.name} är större än 50 MB`);
    else if (chosen.length >= MAX_FILES)
      refused.push(`högst ${MAX_FILES} filer per svar`);
    else chosen = [...chosen, file];
  }
  notice = refused.length ? `Bifogades inte: ${refused.join(', ')}.` : '';
  renderFiles();
}

/** Connects the attach button to the hidden file picker. `changed` redraws the reply controls. */
export function wireAttachments(changed: () => void): void {
  const picker = control<HTMLInputElement>('#reader-files');
  control<HTMLButtonElement>('#reader-attach').onclick = () => picker.click();
  picker.onchange = () => {
    add([...(picker.files ?? [])]);
    picker.value = '';
    changed();
  };
  control('#reader-attachments').addEventListener('input', changed);
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Unreadable file'));
    reader.readAsDataURL(file);
  });
}

/** Uploads the files in order and returns their ids; throws when one fails. */
export async function uploadFiles(
  files: readonly File[],
  progress: (done: number, total: number) => void,
): Promise<string[]> {
  const ids: string[] = [];
  for (const file of files) {
    progress(ids.length, files.length);
    const response = await postJson('api/attachments', {
      name: file.name,
      type: file.type,
      data: await base64(file),
    });
    const refusal = entranceRefusal(response);
    if (refusal) throw new PhoneRefused(refusal);
    if (!response.ok) throw new Error(`Upload failed: ${file.name}`);
    const { id } = (await response.json()) as { id: string };
    ids.push(id);
  }
  return ids;
}
