import { desktopBoundary } from './scripts/desktop-bundle.mjs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [desktopBoundary(), react(), tailwindcss()],
  optimizeDeps: { exclude: ['libavoid-js'] },
  resolve: {
    preserveSymlinks: false,
    conditions: [
      '@evidence/source',
      'module',
      'browser',
      'development|production',
    ],
  },
  build: {
    outDir: '.vite/renderer/main_window',
    emptyOutDir: true,
  },
  server: {
    headers: {
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ws://localhost:4200 http://localhost:4200",
    },
    port: 4200,
    strictPort: true,
  },
});
