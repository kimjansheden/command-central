import { fork } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Embedder } from './textEmbedder';

const WORKER = fileURLToPath(
  new URL('../scripts/embedding-worker.mjs', import.meta.url),
);
type Reply = { id: number; vectors?: Float32Array[]; error?: string };
const { PRIORITY_LOW, PRIORITY_BELOW_NORMAL } = os.constants.priority;

/**
 * Runs the one model instance for indexing and queries in a separate Node
 * process, so its memory (mostly the tokenizer's vocabulary) never stays in
 * the server and ends with the process. The process runs in the idle class
 * (`PRIORITY_LOW`), which only receives CPU time that other work leaves
 * unused. While an urgent (query) request is outstanding it is raised to
 * below normal, and the worker serves urgent requests before queued bulk
 * batches. Structured-clone IPC passes vectors as typed arrays.
 */
export function startEmbeddingProcess(
  cacheDir: string,
  threads: number,
): Promise<Embedder> {
  const child = fork(WORKER, [cacheDir, String(threads)], {
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  });
  let urgent = 0;
  const prioritize = (change: number) => {
    const before = urgent;
    urgent += change;
    if (!child.pid || before > 0 === urgent > 0) return;
    try {
      os.setPriority(
        child.pid,
        urgent > 0 ? PRIORITY_BELOW_NORMAL : PRIORITY_LOW,
      );
    } catch {
      // The process has already exited; its pending requests fail below.
    }
  };
  if (child.pid) os.setPriority(child.pid, PRIORITY_LOW);
  const pending = new Map<
    number,
    {
      resolve: (vectors: Float32Array[]) => void;
      reject: (error: Error) => void;
    }
  >();
  const failAll = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  child.on('message', (reply: Reply) => {
    const request = pending.get(reply.id);
    pending.delete(reply.id);
    if (reply.vectors) request?.resolve(reply.vectors);
    else request?.reject(new Error(reply.error ?? 'Embedding failed'));
  });
  child.once('exit', () => failAll(new Error('Embedding process exited')));
  child.once('error', failAll);
  let next = 0;
  return Promise.resolve({
    embed: (texts, isUrgent = false) => {
      if (isUrgent) prioritize(1);
      return new Promise<Float32Array[]>((resolve, reject) => {
        const id = (next += 1);
        pending.set(id, { resolve, reject });
        child.send({ id, texts, urgent: isUrgent });
      }).finally(() => {
        if (isUrgent) prioritize(-1);
      });
    },
    dispose: () => {
      child.kill();
      return Promise.resolve();
    },
  });
}
