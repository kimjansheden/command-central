import { readFile, stat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { z } from 'zod';
import { isSnapshot } from '../shared/view';
import type { ThreadUsage, UsagePart } from '../types';

const amount = z.number().finite().nonnegative();
const epoch = amount.max(8_640_000_000_000);
const id = z.string().min(1).max(256);
const schema = z.object({
  version: z.literal(1),
  provider: z.enum(['codex', 'claude']),
  asOf: epoch,
  window: z
    .object({ reset: epoch, observed: epoch, used: amount.max(100) })
    .nullable(),
  threads: z.array(
    z.object({
      id,
      parent: id.nullable(),
      tokens: amount.int(),
      credits: amount.nullish(),
      usd: amount.nullable(),
      weight: amount.nullable(),
      fallback: z.boolean().optional(),
    }),
  ),
});
type Report = z.infer<typeof schema>;
type Entry = Report['threads'][number];

/** Index exclusive counters once. Quota weights include all observed work, even hidden chats. */
export function indexUsage(value: unknown, provider: string, now: number) {
  const report = schema.parse(value);
  if (report.provider !== provider) throw new Error('Wrong usage provider');
  const byId = new Map<string, Entry>();
  const children = new Map<string, Entry[]>();
  let total = 0;
  for (const row of report.threads) {
    if (byId.has(row.id)) throw new Error('Duplicate usage id');
    byId.set(row.id, row);
    total += row.weight ?? 0;
    if (row.parent) {
      const group = children.get(row.parent) ?? [];
      group.push(row);
      children.set(row.parent, group);
    }
  }
  const w = report.window;
  const period =
    w &&
    total > 0 &&
    w.observed >= w.reset - 604800 &&
    w.observed <= now &&
    now < w.reset
      ? w
      : null;
  return (key: string): ThreadUsage | undefined => {
    const root = byId.get(key);
    const queue = root
      ? [{ row: root, depth: 0 }]
      : (children.get(key) ?? []).map((row) => ({ row, depth: 1 }));
    if (!queue.length) return undefined;
    const seen = new Set<string>();
    const parts: UsagePart[] = [];
    let fallback = false;
    for (const { row, depth } of queue) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      fallback ||= !!row.fallback;
      parts.push({
        id: row.id.split('/').at(-1) || row.id,
        depth,
        tokens: row.tokens,
        credits: row.credits ?? null,
        usd: row.usd,
        weekly:
          period && row.weight !== null
            ? (period.used * row.weight) / total
            : null,
      });
      for (const child of children.get(row.id) ?? [])
        queue.push({ row: child, depth: depth + 1 });
    }
    return {
      asOf: report.asOf,
      reset: period?.reset ?? null,
      observed: period?.observed ?? null,
      fallback,
      parts,
    };
  };
}

async function load(provider: 'claude' | 'codex') {
  const folder = process.env[provider.toUpperCase() + '_USAGE_OUTPUT'];
  if (!folder || !isAbsolute(folder)) return;
  try {
    const path = join(folder, 'thread-usage.json');
    const info = await stat(path);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) return;
    return indexUsage(
      JSON.parse(await readFile(path, 'utf8')),
      provider,
      Date.now() / 1000,
    );
  } catch {
    // An absent or incomplete optional report must never block access to chats.
    return undefined;
  }
}

/** Enrich only the local browser snapshot, never the relay or the agent CLI. */
export async function withThreadUsage(value: unknown) {
  if (!isSnapshot(value)) return value;
  const [codex, claude] = await Promise.all([load('codex'), load('claude')]);
  if (!codex && !claude) return value;
  return {
    ...value,
    chats: value.chats.map((chat) => {
      const provider = chat.source.replace(/-cli$/, '');
      const usage =
        provider === 'codex'
          ? codex?.(chat.nativeId)
          : provider === 'claude'
            ? claude?.(chat.cliSessionId || chat.nativeId)
            : undefined;
      return usage ? { ...chat, usage } : chat;
    }),
  };
}
