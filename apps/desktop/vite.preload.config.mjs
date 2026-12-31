import { desktopBoundary } from './scripts/desktop-bundle.mjs';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [desktopBoundary()],
  resolve: {
    conditions: [
      '@evidence/source',
      'node',
      'module',
      'development|production',
    ],
  },
  build: {
    rollupOptions: {
      output: { entryFileNames: 'preload.js' },
    },
  },
});
