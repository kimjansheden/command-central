import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Finds exported APIs through the installed entry's imports, excluding unrelated leftover bundles. */
export async function findGeminiModule(entry, names) {
  const pending = [entry];
  const visited = new Set();
  while (pending.length) {
    const file = pending.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    let source;
    try {
      source = await readFile(file, 'utf8');
    } catch (error) {
      // Bundled help examples can contain relative import strings for files that are not dependencies.
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const exportStart = source.lastIndexOf('export {');
    const exports =
      exportStart < 0 ? '' : source.slice(exportStart).split('};', 1)[0];
    if (names.every((name) => new RegExp(`\\b${name}\\b`).test(exports)))
      return file;
    for (const match of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["'](\.[^"']+\.js)["']/g,
    )) {
      const dependency = path.resolve(path.dirname(file), match[1]);
      if (!visited.has(dependency)) pending.push(dependency);
    }
  }
  throw new Error('The installed Gemini CLI does not expose the required API');
}

/** Resolves the active global Gemini installation used by the catalog and per-process settings adapter. */
export async function installedGemini() {
  const globalRoot = execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['root', '-g'],
    {
      encoding: 'utf8',
      windowsHide: true,
      shell: process.platform === 'win32',
    },
  ).trim();
  const root = path.join(globalRoot, '@google/gemini-cli');
  const manifest = JSON.parse(
    await readFile(path.join(root, 'package.json'), 'utf8'),
  );
  const entry = path.resolve(
    root,
    typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.gemini,
  );
  const module = await findGeminiModule(entry, [
    'ModelConfigService',
    'DEFAULT_MODEL_CONFIGS',
  ]);
  return {
    entry,
    root,
    module,
    manifest,
    library: await import(pathToFileURL(module).href),
  };
}
