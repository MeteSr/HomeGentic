/**
 * Test data Playwright injects before the page loads (`addInitScript`) as
 * `window.__e2e_<key>`, so specs run without canisters (tests/e2e/helpers).
 * App code reads and writes it only through these helpers, and only dev
 * builds read it: a production page ignores anything set on window.
 */

type E2eWindow = Record<string, unknown>;

function e2eWindow(): E2eWindow | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as E2eWindow);
}

/** The injected `window.__e2e_<key>`, or undefined (always, outside dev builds). */
export function e2eMock<T = any>(key: string): T | undefined {
  if (!import.meta.env.DEV) return undefined;
  return e2eWindow()?.[`__e2e_${key}`] as T | undefined;
}

/** True when a test injected `window.__e2e_<key>`, even as null (dev builds only). */
export function hasE2eMock(key: string): boolean {
  const w = e2eWindow();
  return import.meta.env.DEV && !!w && `__e2e_${key}` in w;
}

/** Write `window.__e2e_<key>`, for mocks that keep state between calls. */
export function setE2eMock(key: string, value: unknown): void {
  const w = e2eWindow();
  if (w) w[`__e2e_${key}`] = value;
}

/**
 * The mutable mock store `window.__e2e_<key>`, created by `init` on first use.
 * Also used where a canister isn't deployed, so it isn't limited to dev builds.
 */
export function e2eStore<T>(key: string, init: () => T): T {
  const w = (e2eWindow() ?? (globalThis as unknown as E2eWindow));
  const k = `__e2e_${key}`;
  if (w[k] === undefined) w[k] = init();
  return w[k] as T;
}
