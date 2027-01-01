import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

const testWindow = (
  globalThis as typeof globalThis & { jsdom: { window: Window } }
).jsdom.window;
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: testWindow.localStorage,
});

class ResizeObserverStub {
  observe(): void {
    return undefined;
  }

  unobserve(): void {
    return undefined;
  }

  disconnect(): void {
    return undefined;
  }
}

if (!('ResizeObserver' in globalThis)) {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: ResizeObserverStub,
    configurable: true,
    writable: true,
  });
}

if (!('IntersectionObserver' in globalThis)) {
  class IntersectionObserverStub {
    constructor(private readonly callback: IntersectionObserverCallback) {}

    observe(target: Element): void {
      // JSDOM has no layout; the default fixture is in view.
      this.callback(
        [{ target, intersectionRatio: 1 } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }

    unobserve(): void {
      return undefined;
    }

    disconnect(): void {
      return undefined;
    }
  }

  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: IntersectionObserverStub,
    configurable: true,
    writable: true,
  });
}

if (!('scrollIntoView' in Element.prototype)) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: () => undefined,
    configurable: true,
    writable: true,
  });
}

if (!('setPointerCapture' in HTMLElement.prototype)) {
  Object.defineProperties(HTMLElement.prototype, {
    setPointerCapture: { value: () => undefined, configurable: true },
    releasePointerCapture: { value: () => undefined, configurable: true },
    hasPointerCapture: { value: () => false, configurable: true },
  });
}

if (!('DOMMatrixReadOnly' in globalThis)) {
  class DOMMatrixReadOnlyStub {
    m22 = 1;

    constructor(transform?: string) {
      const scale = /scale\(\s*(-?[\d.]+)\s*\)/.exec(transform ?? '');

      if (scale?.[1] !== undefined) this.m22 = Number(scale[1]);
    }
  }

  Object.defineProperty(globalThis, 'DOMMatrixReadOnly', {
    value: DOMMatrixReadOnlyStub,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  localStorage.removeItem('evidence.canvas.lens');
  cleanup();
});
