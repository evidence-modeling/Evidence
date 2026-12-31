import { desktopBoundary } from './scripts/desktop-bundle.mjs';
import { defineConfig } from 'vite';

const SOURCE_CONDITIONS = [
  '@evidence/source',
  'module',
  'development|production',
];

export default defineConfig({
  plugins: [desktopBoundary('main')],
  resolve: { conditions: SOURCE_CONDITIONS },
  build: {
    rolldownOptions: {
      platform: 'node',
    },
  },
});
