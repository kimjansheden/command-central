import { setTimeout as delay } from 'node:timers/promises';
import writeFileAtomic from 'write-file-atomic';

/** What Windows answers while another program has the file open: a reader, an indexer, an antivirus. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const LAST_DELAY_MS = 640;

/** Runs `operation` again, for a little over a second in all, while the file it replaces is held. */
export async function retryWhileHeld<T>(
  operation: () => Promise<T>,
): Promise<T> {
  for (let wait = 10; ; wait *= 2) {
    try {
      return await operation();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!HELD.has(code) || wait > LAST_DELAY_MS) throw error;
      await delay(wait);
    }
  }
}

/** Replaces a file in one step, so that a reader sees the old text or the new one. */
export const writeWholeFile = (file: string, text: string): Promise<void> =>
  retryWhileHeld(() => writeFileAtomic(file, text));
