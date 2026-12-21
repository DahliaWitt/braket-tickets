/**
 * Errors from scripts that browsers and in-app webviews inject into our pages.
 * Passed to `Sentry.init({ignoreErrors})`, which drops an event when its
 * message contains one of these strings.
 *
 * Each entry names an identifier that appears nowhere in our source or built
 * bundle, so it cannot hide an error from our own code. Never add a generic
 * message here (`Script error.`, `undefined is not an object`, a bare
 * `Can't find variable:`): those shapes also come from real app bugs.
 *
 * Instagram's Android webview error (`Java object is gone`) is not listed: the
 * SDK's own default filters already drop it.
 */
export const INJECTED_SCRIPT_ERRORS: readonly string[] = [
  // Brave on iOS (Firefox iOS code): reader mode, YouTube quality and other
  // scripts that expect `window.__firefox__` to exist. Matched as the two
  // engine-generated messages, not the bare name, so an app error that only
  // mentions the identifier is still reported.
  "evaluating 'window.__firefox__.",
  "Can't find variable: __firefox__",
  // Brave on iOS: wallet shim.
  "evaluating 'window.ethereum.selectedAddress = undefined'",
  // Brave on iOS: night mode, built on Dark Reader.
  "Can't find variable: DarkReader",
  // Instagram in-app browser on iOS: page-hide message to the native app.
  "evaluating 'window.webkit.messageHandlers'",
];
