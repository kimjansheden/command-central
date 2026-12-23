import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Reuse the installed Desktop transport. Titles and ids travel on stdin, never in shell text.
const [bridgeRoot] = process.argv.slice(2);
let input = '';
for await (const chunk of process.stdin) input += chunk;
try {
  const { nativeId, title, operation = 'rename', pipe } = JSON.parse(input);
  if (!['rename', 'archive', 'unarchive', 'delete'].includes(operation))
    throw new Error('Unsupported chat action');
  const bridge = await import(
    pathToFileURL(path.join(bridgeRoot, 'scripts/codex_app.mjs')).href
  );
  const tool =
    operation === 'rename'
      ? 'set_thread_title'
      : operation === 'delete'
        ? 'delete_thread'
        : 'set_thread_archived';
  const args =
    operation === 'rename'
      ? { threadId: nativeId, title }
      : operation === 'delete'
        ? { threadId: nativeId }
        : { threadId: nativeId, archived: operation === 'archive' };
  const connection = pipe ?? bridge.discoverAppPipe();
  // The app requires a chat as the context of a call; the chat itself is one.
  await bridge.callAppTool(connection, tool, args, { threadId: nativeId });
  console.log(JSON.stringify({ ok: true, pipe: connection }));
} catch {
  console.log(JSON.stringify({ ok: false }));
}
