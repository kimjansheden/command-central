import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [bridgeRoot, caller] = process.argv.slice(2);
let input = '';
for await (const chunk of process.stdin) input += chunk;
try {
  const { nativeId, prompt, model, effort } = JSON.parse(input);
  const bridge = await import(
    pathToFileURL(path.join(bridgeRoot, 'scripts/codex_app.mjs')).href
  );
  const result = await bridge.callAppTool(
    bridge.discoverAppPipe(),
    'send_message_to_thread',
    {
      threadId: nativeId,
      prompt,
      ...(model ? { model } : {}),
      ...(effort ? { thinking: effort } : {}),
    },
    { threadId: caller },
  );
  console.log(JSON.stringify({ ok: true, result }));
} catch {
  console.log(JSON.stringify({ ok: false }));
}
