import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Relative asset paths let the same build serve at `/` locally and under the relay's path prefix.
export default defineConfig({
  base: './',
  root: fileURLToPath(new URL('./web', import.meta.url)),
  build: {
    outDir: fileURLToPath(new URL('./dist/web', import.meta.url)),
    emptyOutDir: true,
  },
});
