import {NgModule, signal} from '@angular/core';
import {getTestBed} from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {beforeEach, vi} from 'vitest';
import {
  resetMockAuthClient,
  sharedMockAuthClient,
} from './testing/mock-auth-client';
import {
  CONVEX_AUTH_CONFIRMED,
  CONVEX_AUTH_FAILED,
  CONVEX_AUTH_READY,
} from './app/core/utils/convex-auth-ready';

vi.mock('./lib/auth.client', () => ({
  authClient: sharedMockAuthClient,
}));

beforeEach(() => {
  resetMockAuthClient(sharedMockAuthClient);
});

// Mock matchMedia for JSDOM - BraDarkMode service requires it
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  }),
});

// Polyfill ResizeObserver for JSDOM - ApexCharts requires it
globalThis.ResizeObserver = class ResizeObserver {
  observe() {
    return;
  }
  unobserve() {
    return;
  }
  disconnect() {
    return;
  }
};

// Polyfill IntersectionObserver for JSDOM - Angular @defer requires it
// This mock allows manual triggering of intersection events in tests
class MockIntersectionObserver {
  readonly root: Element | Document | null = null;
  readonly rootMargin: string = '';
  readonly thresholds: readonly number[] = [];
  private callback: IntersectionObserverCallback;
  private elements = new Set<Element>();

  constructor(
    callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit,
  ) {
    this.callback = callback;
    this.root = options?.root ?? null;
    this.rootMargin = options?.rootMargin ?? '';
    this.thresholds = options?.threshold
      ? Array.isArray(options.threshold)
        ? options.threshold
        : [options.threshold]
      : [];
  }

  observe(target: Element): void {
    this.elements.add(target);
  }

  unobserve(target: Element): void {
    this.elements.delete(target);
  }

  disconnect(): void {
    this.elements.clear();
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  trigger(entries: Partial<IntersectionObserverEntry>[]): void {
    const fullEntries = entries.map((entry) => ({
      isIntersecting: true,
      target: document.createElement('div'),
      boundingClientRect: entry.boundingClientRect ?? ({} as DOMRectReadOnly),
      intersectionRatio: 1,
      intersectionRect: entry.intersectionRect ?? ({} as DOMRectReadOnly),
      rootBounds: null,
      time: Date.now(),
      ...entry,
    }));

    this.callback(fullEntries, this as unknown as IntersectionObserver);
  }
}

globalThis.IntersectionObserver =
  MockIntersectionObserver as unknown as typeof IntersectionObserver;

// Polyfill getBBox for JSDOM - ApexCharts requires it
Object.defineProperty(SVGElement.prototype, 'getBBox', {
  writable: true,
  value: () => ({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  }),
});

// Mock BroadcastChannel for environments that don't support it (JSDOM)
if (typeof globalThis.BroadcastChannel === 'undefined') {
  globalThis.BroadcastChannel = class MockBroadcastChannel {
    name: string;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent) => void) | null = null;
    constructor(name: string) {
      this.name = name;
    }
    postMessage() {
      return;
    }
    close() {
      return;
    }
    addEventListener() {
      return;
    }
    removeEventListener() {
      return;
    }
    dispatchEvent() {
      return true;
    }
  };
}

/**
 * Specs do not register convex-angular's auth state, so default the Convex
 * auth gate to "confirmed". Specs that exercise the unconfirmed state provide
 * `CONVEX_AUTH_READY` themselves, which overrides this default and the
 * `CONVEX_AUTH_CONFIRMED` default that follows it.
 */
@NgModule({
  providers: [
    {provide: CONVEX_AUTH_FAILED, useValue: signal(false).asReadonly()},
    {provide: CONVEX_AUTH_READY, useValue: signal(true).asReadonly()},
    {provide: CONVEX_AUTH_CONFIRMED, useExisting: CONVEX_AUTH_READY},
  ],
})
class ConvexAuthReadyTestingModule {}

// Initialize Angular test environment only if not already initialized
const testBed = getTestBed();
if (!testBed.platform) {
  testBed.initTestEnvironment(
    [BrowserTestingModule, ConvexAuthReadyTestingModule],
    platformBrowserTesting(),
  );
}
