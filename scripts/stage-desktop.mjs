import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const target = new URL('dist/desktop-source/', root);
const source = JSON.parse(
  await readFile(new URL('package.json', root), 'utf8'),
);
await mkdir(target, { recursive: true });
await cp(new URL('electron/', root), new URL('electron/', target), {
  recursive: true,
});
// Package the same pure validator used by the backend, without a runtime compiler.
const validator = ts.transpileModule(
  await readFile(new URL('chat-core/main/actions/deepLinks.ts', root), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2023,
    },
  },
).outputText;
await writeFile(new URL('electron/deepLinks.mjs', target), validator);
await cp(new URL('assets/images/', root), new URL('assets/images/', target), {
  recursive: true,
});
await writeFile(
  new URL('package.json', target),
  JSON.stringify(
    {
      name: source.name,
      productName: 'Command Central',
      version: source.version,
      description: source.description,
      license: source.license,
      private: true,
      type: 'module',
      main: 'electron/main.mjs',
    },
    null,
    2,
  ),
);
