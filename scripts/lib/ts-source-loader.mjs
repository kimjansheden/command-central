// Resolves extensionless TypeScript imports and transpiles source modules for Node entry points.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

// Transpiled modules are kept on disk by content, so a process whose sources
// are unchanged never loads the TypeScript compiler (about 40 MB of memory).
const CACHE_DIR = fileURLToPath(
  new URL('../../node_modules/.cache/ts-source-loader/', import.meta.url),
);
const COMPILER_VERSION = JSON.parse(
  readFileSync(require.resolve('typescript/package.json'), 'utf8'),
).version;

/** @type {typeof import('typescript') | undefined} */
let typescript;

const isRelativeWithoutExtension = (specifier) =>
  specifier.startsWith('.') && path.extname(specifier) === '';

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    // Only the "file not found" case is retried; any other error is real.
    if (
      error?.code !== 'ERR_MODULE_NOT_FOUND' ||
      !isRelativeWithoutExtension(specifier)
    ) {
      throw error;
    }
    return nextResolve(`${specifier}.ts`, context);
  }
}

async function transpile(fileName, source) {
  typescript ??= (await import('typescript')).default;
  return typescript.transpileModule(source, {
    fileName,
    compilerOptions: {
      module: typescript.ModuleKind.ESNext,
      target: typescript.ScriptTarget.ES2023,
    },
  }).outputText;
}

/** Stores a transpiled module; a cache that cannot be written only costs a later transpile. */
async function remember(file, output) {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    const partial = `${file}.${process.pid}.tmp`;
    await writeFile(partial, output);
    await rename(partial, file);
  } catch {
    // Intentionally ignored: see the doc comment above.
  }
}

export async function load(url, context, nextLoad) {
  if (!url.endsWith('.ts')) return nextLoad(url, context);
  const fileName = fileURLToPath(url);
  const source = await readFile(fileName, 'utf8');
  const key = createHash('sha256')
    .update(`${COMPILER_VERSION}\0esnext-es2023\0${fileName}\0${source}`)
    .digest('hex');
  const cached = path.join(CACHE_DIR, `${key}.js`);
  let output;
  try {
    output = await readFile(cached, 'utf8');
  } catch {
    output = await transpile(fileName, source);
    await remember(cached, output);
  }
  return { format: 'module', source: output, shortCircuit: true };
}
