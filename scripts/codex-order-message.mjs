import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [bridgeRoot] = process.argv.slice(2);
let input = '';
for await (const chunk of process.stdin) input += chunk;
try {
  const {
    nativeId,
    prompt,
    model,
    effort,
    daybreak = null,
  } = JSON.parse(input);
  const load = (name) =>
    import(pathToFileURL(path.join(bridgeRoot, 'scripts', name)).href);
  const { callAppTool, discoverAppPipe } = await load('codex_app.mjs');
  const { prepareDaybreak } = await load('codex_daybreak.mjs');
  const pipe = discoverAppPipe();
  // The app requires a chat as the context of a call; the chat itself is one.
  const call = (tool, args) =>
    callAppTool(pipe, tool, args, { threadId: nativeId });
  // The message tool has no field for this choice; without a new one, the chat's own is kept.
  await prepareDaybreak(nativeId, daybreak, call);
  const result = await call('send_message_to_thread', {
    threadId: nativeId,
    prompt,
    ...(model ? { model } : {}),
    ...(effort ? { thinking: effort } : {}),
  });
  console.log(JSON.stringify({ ok: true, result }));
} catch {
  console.log(JSON.stringify({ ok: false }));
}
