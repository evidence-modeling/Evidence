import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertSameCamera } from './workbench-camera.mjs';

const camera = (x, y) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1];

test('accepts a 0.0001px translation step but rejects drift on either axis', () => {
  const before = camera(-73.1234, 153.6789);
  const after = camera(-73.1235, 153.679);
  assertSameCamera(after, before);
  assertSameCamera(before, after);
  assertSameCamera(after.map(Math.fround), before.map(Math.fround));
  const origin = camera(0, 0);
  assertSameCamera(camera(0.000125, -0.000125), origin);
  for (const delta of [0.000126, -0.000126, 0.001, -1]) {
    assert.throws(() => assertSameCamera(camera(delta, 0), origin), /m41/);
    assert.throws(() => assertSameCamera(camera(0, delta), origin), /m42/);
  }
});

test('keeps zoom, rotation, shear and all other matrix entries exact', () => {
  const before = camera(10, 20);
  for (let i = 0; i < before.length; i++) {
    if (i === 12 || i === 13) continue;
    const after = camera(10.0001, 20);
    after[i] += Number.EPSILON;
    assert.throws(() => assertSameCamera(after, before), /Camera m/);
  }
});
