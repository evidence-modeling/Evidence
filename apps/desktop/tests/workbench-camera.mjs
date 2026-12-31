import assert from 'node:assert/strict';

export function stableCamera(page) {
  return page
    .locator('[data-region="canvas-viewport"] .react-flow__viewport')
    .evaluate(async (el) => {
      let transform = el.style.transform;
      for (let stable = 0; stable < 3; ) {
        await new Promise(requestAnimationFrame);
        stable = transform === el.style.transform ? stable + 1 : 0;
        transform = el.style.transform;
      }
      if (!transform || transform === 'none')
        throw new Error('Missing canvas camera transform');
      return [...new DOMMatrixReadOnly(transform).toFloat64Array()];
    });
}

// Allow a 0.0001 CSS px serialization step plus Chromium's float rounding.
const translationTolerance = 0.000125;

export function assertSameCamera(actual, expected, context) {
  assert.equal(actual.length, 16);
  assert.equal(expected.length, 16);
  for (let i = 0; i < 16; i++) {
    // DOMMatrix is column-major: only m41 and m42 translate the canvas.
    const translation = i === 12 || i === 13;
    const same = translation
      ? Math.abs(actual[i] - expected[i]) <= translationTolerance
      : actual[i] === expected[i];
    if (!same) {
      const component = `m${Math.floor(i / 4) + 1}${(i % 4) + 1}`;
      assert.fail(
        `Camera ${component}: ${expected[i]} → ${actual[i]}${context ? ` ${context}` : ''}`,
      );
    }
  }
}
