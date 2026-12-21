// Embedding worker; the parent owns its lifetime and scheduling priority.
import { register } from 'node:module';

register(
  new URL('./lib/ts-source-loader.mjs', import.meta.url),
  import.meta.url,
);
const { createEmbedder } = await import('../src/textEmbedder.ts');

const [cacheDir, threads] = process.argv.slice(2);
const embedder = createEmbedder(cacheDir, Number(threads));
embedder.catch(() => {});
// One request runs at a time, so a burst never multiplies CPU use. Urgent
// (query) requests are served before queued bulk batches; a batch already
// running finishes first.
const urgent = [];
const bulk = [];
let busy = false;

async function drain() {
  if (busy) return;
  busy = true;
  try {
    for (let request; (request = urgent.shift() ?? bulk.shift());) {
      try {
        const vectors = await (await embedder).embed(request.texts);
        process.send({ id: request.id, vectors });
      } catch (error) {
        process.send({
          id: request.id,
          error: String(error?.message ?? error),
        });
      }
    }
  } finally {
    busy = false;
  }
}

process.on('message', (request) => {
  (request.urgent ? urgent : bulk).push(request);
  void drain();
});
process.on('disconnect', () => process.exit(0));
