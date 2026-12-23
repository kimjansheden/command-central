import { spawn } from 'node:child_process';
import os from 'node:os';

/** Decodes complete stdout records, leaving a partial trailing record for the next chunk. */
function jsonLines(buffer: string): { remainder: string; values: unknown[] } {
  const lines = buffer.split('\n');
  const remainder = lines.pop() ?? '';
  const values: unknown[] = [];
  for (const line of lines) {
    try {
      values.push(JSON.parse(line));
    } catch {
      /* CLI diagnostics are not metadata. */
    }
  }
  return { remainder, values };
}

/**
 * Executes a metadata subprocess with bounded stdout and lifetime. The selector decides which
 * JSON record completes the exchange. Claude keeps stdin open for its control response;
 * metadata scripts can close stdin immediately. cwd selects the project whose settings are read;
 * omitted cwd isolates metadata from the caller's project. Only this child is terminated.
 */
export function readJsonProcess(
  command: string[],
  input: string,
  select: (value: unknown) => unknown,
  closeInput = false,
  cwd = os.tmpdir(),
  timeoutMs = 30000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0]!, command.slice(1), {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buffer = '';
    let received = 0;
    let settled = false;
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const complete = () => (error ? reject(error) : resolve(value));
      if (child.exitCode === null && child.signalCode === null && child.pid)
        child.once('exit', complete);
      else complete();
      child.kill();
    };
    const timer = setTimeout(
      () => finish(new Error('Metadata subprocess timeout')),
      timeoutMs,
    );
    child.once('error', (error) => finish(error));
    child.once('exit', () =>
      finish(new Error('Metadata subprocess exited before its response')),
    );
    child.stdin.on('error', () =>
      finish(new Error('Metadata subprocess input failed')),
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      received += Buffer.byteLength(chunk, 'utf8');
      if (received > 8 * 1024 * 1024)
        return finish(new Error('Metadata response too large'));
      const parsed = jsonLines(buffer + chunk);
      buffer = parsed.remainder;
      for (const value of parsed.values) {
        const selected = select(value);
        if (selected !== undefined) {
          finish(undefined, selected);
          return;
        }
      }
    });
    if (closeInput) child.stdin.end(input);
    else child.stdin.write(input);
  });
}
