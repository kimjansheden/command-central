import { readdir } from 'node:fs/promises';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CentralConfig } from './config';

/**
 * The skills installed for one provider on this computer, read from the
 * `SKILL.md` front matter in that provider's user-level skill folder. The
 * list tells the operator what a chat can be asked to use; it runs nothing.
 */

export type ProviderSkill = { name: string; description: string };
type Provider = 'claude' | 'codex' | 'gemini';

/** Front matter sits at the top of the file; this much holds it. */
const HEAD_BYTES = 4096;
const MAX_DESCRIPTION_CHARS = 300;
/** A folder is read again at most this often. */
const CACHE_MS = 60_000;

/** Each provider's user-level skill folders, from the configured provider homes. */
export function skillRoots(config: CentralConfig, provider: Provider) {
  if (provider === 'codex') return [path.join(config.codexHome, 'skills')];
  if (provider === 'claude')
    return [path.join(path.dirname(config.claudeTranscriptRoot), 'skills')];
  const homes = config.geminiHomes?.length
    ? config.geminiHomes
    : [path.join(os.homedir(), '.gemini')];
  return homes.map((home) => path.join(home, 'skills'));
}

async function head(file: string): Promise<string | null> {
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** One front-matter value written on its line, with or without quotes. */
function field(frontMatter: string, name: string): string {
  const value = new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(frontMatter)?.[1];
  return (value ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
}

async function readSkill(directory: string): Promise<ProviderSkill | null> {
  const text = await head(path.join(directory, 'SKILL.md'));
  if (text === null) return null;
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const description = field(frontMatter, 'description');
  return {
    name: field(frontMatter, 'name') || path.basename(directory),
    description:
      description.length > MAX_DESCRIPTION_CHARS
        ? `${description.slice(0, MAX_DESCRIPTION_CHARS)}…`
        : description,
  };
}

async function folders(directory: string): Promise<string[]> {
  const names = await readdir(directory).catch(() => []);
  return names.map((name) => path.join(directory, name));
}

/** Skills directly in a folder, and those one level down in a folder that only groups them. */
async function skillsIn(root: string): Promise<ProviderSkill[]> {
  const found = await Promise.all(
    (await folders(root)).map(async (directory) => {
      const skill = await readSkill(directory);
      if (skill) return [skill];
      const nested = await Promise.all(
        (await folders(directory)).map(readSkill),
      );
      return nested.filter((item) => item !== null);
    }),
  );
  return found.flat();
}

const cache = new Map<string, { atMs: number; skills: ProviderSkill[] }>();

/** The provider's skills by name, each once; a missing folder gives an empty list. */
export async function readProviderSkills(
  config: CentralConfig,
  provider: Provider,
  nowMs = Date.now(),
): Promise<{ skills: ProviderSkill[] }> {
  const roots = skillRoots(config, provider);
  const key = roots.join('\n');
  const cached = cache.get(key);
  if (cached && nowMs - cached.atMs < CACHE_MS)
    return { skills: cached.skills };
  const byName = new Map<string, ProviderSkill>();
  for (const skill of (await Promise.all(roots.map(skillsIn))).flat())
    if (!byName.has(skill.name)) byName.set(skill.name, skill);
  const skills = [...byName.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  cache.set(key, { atMs: nowMs, skills });
  return { skills };
}
