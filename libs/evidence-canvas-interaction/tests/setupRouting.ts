/// <reference lib="dom" />

import { readFile } from 'node:fs/promises';
import { initCanvasRoutingRuntime } from '../src/engine/routerRuntime.js';

const bytes = await readFile(
  new URL(import.meta.resolve('libavoid-js/libavoid.wasm')),
);
await initCanvasRoutingRuntime(await WebAssembly.compile(bytes));
