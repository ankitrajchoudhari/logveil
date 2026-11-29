import react from '@vitejs/plugin-react';
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Copies the manifest, service worker and icons next to the extension build. */
function chromeExtension(): Plugin {
  return {
    name: 'logveil-chrome-extension',
    apply: 'build',
    closeBundle() {
      cpSync(resolve(__dirname, 'extension'), resolve(__dirname, 'dist-extension'), { recursive: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  const extension = mode === 'extension';
  return {
    plugins: [react(), ...(extension ? [chromeExtension()] : [])],
    // Extension pages are served from chrome-extension://<id>/, so paths must be relative.
    base: extension ? './' : '/',
    // Extension builds read the same .env files as production.
    envDir: __dirname,
    build: {
      outDir: extension ? 'dist-extension' : 'dist',
      emptyOutDir: true,
      target: 'es2022',
      chunkSizeWarningLimit: 1000,
    },
    test: {
      include: ['tests/**/*.test.ts'],
    },
  };
});
