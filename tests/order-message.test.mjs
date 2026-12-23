import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('native reminder adapter forwards model and thinking as API fields and never performs an archive operation', async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'orders-native-adapter-'),
  );
  const caller = '10000000-0000-4000-8000-000000000001';
  try {
    await mkdir(path.join(directory, 'scripts'));
    await writeFile(
      path.join(directory, 'scripts/codex_app.mjs'),
      `export const discoverAppPipe = () => 'synthetic-pipe';
export async function callAppTool(pipe, tool, args, context) { return {pipe, tool, args, context, prepared: globalThis.prepared}; }`,
    );
    await writeFile(
      path.join(directory, 'scripts/codex_daybreak.mjs'),
      `export async function prepareDaybreak(thread, choice, call) {
  if (choice === true) throw new Error('synthetic refusal');
  globalThis.prepared = { thread, choice, reads: (await call('read_thread', {})).tool };
}`,
    );
    const invoke = (input) =>
      new Promise((resolve, reject) => {
        const child = execFile(
          process.execPath,
          [
            fileURLToPath(
              new URL('../scripts/codex-order-message.mjs', import.meta.url),
            ),
            directory,
            caller,
          ],
          { windowsHide: true, timeout: 10000 },
          (error, stdout) =>
            error ? reject(error) : resolve(JSON.parse(stdout)),
        );
        child.stdin.end(JSON.stringify(input));
      });
    const target = '20000000-0000-4000-8000-000000000001';
    const switched = await invoke({
      nativeId: target,
      prompt: 'Example operator reminder',
      model: 'example-model',
      effort: 'ultra',
    });
    assert.deepEqual(switched, {
      ok: true,
      result: {
        pipe: 'synthetic-pipe',
        tool: 'send_message_to_thread',
        args: {
          threadId: target,
          prompt: 'Example operator reminder',
          model: 'example-model',
          thinking: 'ultra',
        },
        context: { threadId: caller },
        prepared: { thread: target, choice: null, reads: 'read_thread' },
      },
    });
    const retained = await invoke({
      nativeId: target,
      prompt: 'Keep current settings',
    });
    assert.deepEqual(retained.result.args, {
      threadId: target,
      prompt: 'Keep current settings',
    });
    // The choice is prepared before the message, which has no field for it.
    const ended = await invoke({
      nativeId: target,
      prompt: 'Example reminder',
      daybreak: false,
    });
    assert.equal(ended.result.prepared.choice, false);
    assert.equal('daybreak' in ended.result.args, false);
    // A choice that cannot take effect sends nothing.
    assert.deepEqual(
      await invoke({ nativeId: target, prompt: 'Example', daybreak: true }),
      { ok: false },
    );
  } finally {
    assert.equal(
      path.dirname(path.resolve(directory)),
      path.resolve(os.tmpdir()),
    );
    assert.ok(path.basename(directory).startsWith('orders-native-adapter-'));
    await rm(directory, { recursive: true, force: true });
  }
});
