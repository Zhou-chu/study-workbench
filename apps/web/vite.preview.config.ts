import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The hosted review artifact uses a different entry point from the native SPA.
const root = fileURLToPath(new URL('./preview/', import.meta.url));
export default defineConfig({
  root,
  publicDir: fileURLToPath(new URL('./public/', import.meta.url)),
  envDir: false,
  define: { __SPA_ARTIFACT__: 'null' },
  build: { outDir: 'dist', sourcemap: false },
});
