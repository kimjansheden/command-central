import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseThinkingLevels,
  geminiEfforts,
} from '../scripts/lib/gemini-levels.mjs';
import { findGeminiModule } from '../scripts/lib/gemini-cli.mjs';
import { geminiThinkingEnvironment } from '../scripts/lib/gemini-thinking.mjs';
import { spawnSync } from 'node:child_process';

test('provider capability columns and arbitrary level names determine each model choice', () => {
  const levels = parseThinkingLevels(`
| Levels Supported | Model | Default Thinking |
| --- | --- | --- |
| low, synthetic-deep | gemini-synthetic-pro | On |
| high | gemini-synthetic-flash | On |
`);
  const service = {
    getResolvedConfig: ({ model }) => ({
      generateContentConfig: {
        thinkingConfig: model.endsWith('budget')
          ? { thinkingBudget: -1 }
          : { thinkingLevel: 'HIGH' },
      },
    }),
  };
  assert.deepEqual(geminiEfforts(service, 'gemini-synthetic-pro', levels), [
    'low',
    'synthetic-deep',
  ]);
  assert.deepEqual(geminiEfforts(service, 'gemini-synthetic-flash', levels), [
    'high',
  ]);
  assert.deepEqual(
    geminiEfforts(service, 'gemini-synthetic-budget', levels),
    [],
  );
  assert.deepEqual(geminiEfforts(service, 'gemini-unknown', levels), []);
  assert.throws(() => parseThinkingLevels('Not a capability table'));
});

test('module discovery follows the active entry including dynamic imports and excludes unrelated bundles', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'central-gemini-modules-'));
  try {
    await writeFile(
      path.join(root, 'entry.js'),
      `import './shared.js'; await import('./settings.js');`,
    );
    await writeFile(
      path.join(root, 'shared.js'),
      `const example = 'from "./nonexistent.js"'; export { Other };`,
    );
    await writeFile(
      path.join(root, 'settings.js'),
      'export { loadSettings, USER_SETTINGS_PATH };',
    );
    await writeFile(path.join(root, 'unrelated.js'), 'export { Stale };');
    assert.equal(
      await findGeminiModule(path.join(root, 'entry.js'), [
        'loadSettings',
        'USER_SETTINGS_PATH',
      ]),
      path.join(root, 'settings.js'),
    );
    assert.equal(
      await findGeminiModule(path.join(root, 'entry.js'), ['Other']),
      path.join(root, 'shared.js'),
    );
    await assert.rejects(
      findGeminiModule(path.join(root, 'entry.js'), ['Stale']),
    );
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('central-gemini-modules-'));
    await rm(root, { recursive: true, force: true });
  }
});

test('a process-scoped preload reaches native relaunches and leaves unrelated Node processes unchanged', async () => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'central-gemini-process-'),
  );
  const root = path.join(temporary, 'synthetic installation');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(root);
  try {
    const module = path.join(root, 'api.mjs');
    await writeFile(
      module,
      `export class ModelConfigService {
      getResolvedConfig(context) { return {model:context.model,generateContentConfig:{temperature:0.2,thinkingConfig:{includeThoughts:true,thinkingLevel:'HIGH'}}}; }
    }`,
    );
    const driver = path.join(root, 'driver.mjs');
    await writeFile(
      driver,
      `import { ModelConfigService } from './api.mjs';
      const service = new ModelConfigService();
      console.log(JSON.stringify({main:service.getResolvedConfig({model:'synthetic-model',isChatModel:true}),helper:service.getResolvedConfig({model:'synthetic-model',isChatModel:false}),other:service.getResolvedConfig({model:'synthetic-other',isChatModel:true})}));`,
    );
    const entry = path.join(root, 'entry.mjs');
    await writeFile(
      entry,
      `import { spawnSync } from 'node:child_process';
      const child = spawnSync(process.execPath, [${JSON.stringify(driver)}], {env:process.env,encoding:'utf8'});
      process.stdout.write(child.stdout); process.stderr.write(child.stderr); process.exitCode=child.status;`,
    );
    const env = geminiThinkingEnvironment({
      root,
      module,
      model: 'synthetic-model',
      effort: 'low',
    });
    const result = spawnSync(process.execPath, [entry], {
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(
      output.main.generateContentConfig.thinkingConfig.thinkingLevel,
      'LOW',
    );
    assert.equal(output.main.generateContentConfig.temperature, 0.2);
    assert.equal(
      output.main.generateContentConfig.thinkingConfig.includeThoughts,
      true,
    );
    assert.equal(
      output.helper.generateContentConfig.thinkingConfig.thinkingLevel,
      'HIGH',
    );
    assert.equal(
      output.other.generateContentConfig.thinkingConfig.thinkingLevel,
      'HIGH',
    );
    const unrelated = path.join(temporary, 'unrelated.mjs');
    await writeFile(
      unrelated,
      `import { ModelConfigService } from ${JSON.stringify(pathToFileURL(module).href)};
      console.log(new ModelConfigService().getResolvedConfig({model:'synthetic-model',isChatModel:true}).generateContentConfig.thinkingConfig.thinkingLevel);`,
    );
    const ignored = spawnSync(process.execPath, [unrelated], {
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    assert.equal(ignored.status, 0, ignored.stderr);
    assert.equal(ignored.stdout.trim(), 'HIGH');
  } finally {
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('central-gemini-process-'));
    await rm(temporary, { recursive: true, force: true });
  }
});
