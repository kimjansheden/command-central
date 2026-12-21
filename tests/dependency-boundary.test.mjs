import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('package dependencies resolve independently of a surrounding workspace', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  );
  assert.ok(
    manifest.dependencies.typescript,
    'The source loader must have a declared runtime compiler',
  );
  for (const dependencies of [
    manifest.dependencies,
    manifest.devDependencies,
  ]) {
    for (const [name, version] of Object.entries(dependencies)) {
      assert.doesNotMatch(
        version,
        /^(?:file:|link:|workspace:|\.{1,2}[\\/])/u,
        name,
      );
    }
  }
});
