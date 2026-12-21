import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** Measurement helpers for the performance tests: process IO, CPU, memory and bytes read through a ReadOnlyFs. */

/**
 * Bytes a process has read and written so far, its CPU time in milliseconds
 * and its resident memory, as the operating system counts them.
 */
export function processIo(pid = process.pid) {
  if (process.platform === 'win32') {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; "$($p.ReadTransferCount) $($p.WriteTransferCount) $($p.KernelModeTime + $p.UserModeTime) $($p.WorkingSetSize)"`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    const [read, write, cpu100ns, rss] = result.stdout
      .trim()
      .split(/\s+/)
      .map(Number);
    if (![read, write, cpu100ns, rss].every(Number.isFinite))
      throw new Error('Process counters unavailable');
    return { read, write, cpuMs: cpu100ns / 10_000, rss };
  }
  const io = readFileSync(`/proc/${pid}/io`, 'utf8');
  const field = (text, name) =>
    Number(text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1]);
  const stat =
    readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ') ?? [];
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  return {
    read: field(io, 'rchar'),
    write: field(io, 'wchar'),
    // utime and stime, in clock ticks of 10 ms.
    cpuMs: (Number(stat[11]) + Number(stat[12])) * 10,
    rss: field(status, 'VmRSS') * 1024,
  };
}

/** Collects garbage so heap figures compare live data only. */
export function collectGarbage() {
  if (typeof globalThis.gc !== 'function') {
    setFlagsFromString('--expose-gc');
    globalThis.gc = runInNewContext('gc');
  }
  globalThis.gc();
  globalThis.gc();
}

/** Runs `work` and returns its wall time, CPU time and process IO. */
export async function measure(work) {
  const io = processIo();
  const cpu = process.cpuUsage();
  const started = performance.now();
  const value = await work();
  const wallMs = performance.now() - started;
  const used = process.cpuUsage(cpu);
  const after = processIo();
  return {
    value,
    wallMs,
    cpuMs: (used.user + used.system) / 1000,
    readBytes: after.read - io.read,
    writeBytes: after.write - io.write,
  };
}

/**
 * Wraps a ReadOnlyFs and counts the bytes each call reads. A chunk read
 * counts the whole requested range, a text read the whole file.
 */
export function countingFs(inner) {
  const counter = { bytes: 0, calls: [] };
  const count = (op, path, bytes) => {
    counter.bytes += bytes;
    counter.calls.push({ op, path, bytes });
  };
  counter.fs = {
    stat: (path) => inner.stat(path),
    listDir: (path) => inner.listDir(path),
    async readText(path) {
      const text = await inner.readText(path);
      count('readText', path, Buffer.byteLength(text));
      return text;
    },
    async readTail(path, maxBytes) {
      const text = await inner.readTail(path, maxBytes);
      const stat = await inner.stat(path);
      count('readTail', path, Math.min(maxBytes, stat?.sizeBytes ?? maxBytes));
      return text;
    },
    async readChunkBefore(path, endByte, maxBytes) {
      const chunk = await inner.readChunkBefore(path, endByte, maxBytes);
      count(
        'readChunkBefore',
        path,
        chunk.endByte - Math.max(0, chunk.endByte - maxBytes),
      );
      return chunk;
    },
  };
  counter.reset = () => {
    counter.bytes = 0;
    counter.calls = [];
  };
  return counter;
}

/** Formats a measured value against its budget for the test log. */
export function report(name, measured, budget, unit) {
  const share = Math.round((measured / budget) * 100);
  console.log(
    `  ${name}: ${format(measured, unit)} of ${format(budget, unit)} (${share} %)`,
  );
}

function format(value, unit) {
  if (unit === 'bytes') {
    if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
    if (value >= 1024) return `${(value / 1024).toFixed(1)} kB`;
    return `${value} B`;
  }
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${unit}`;
}
