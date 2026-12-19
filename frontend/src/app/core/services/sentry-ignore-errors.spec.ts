import {
  BrowserClient,
  defaultStackParser,
  eventFiltersIntegration,
  makeFetchTransport,
} from '@sentry/angular';
import {describe, expect, it} from 'vitest';
import {INJECTED_SCRIPT_ERRORS} from './sentry-ignore-errors';

type ProcessEvent = NonNullable<
  ReturnType<typeof eventFiltersIntegration>['processEvent']
>;
type SentryEvent = Parameters<ProcessEvent>[0];

// Runs an event through the SDK's real event filter, configured the way
// sentry-loader.ts configures Sentry.init. `true` means Sentry would send it.
async function isReported(event: SentryEvent): Promise<boolean> {
  const client = new BrowserClient({
    ignoreErrors: [...INJECTED_SCRIPT_ERRORS],
    integrations: [],
    stackParser: defaultStackParser,
    transport: makeFetchTransport,
  });
  const processEvent = eventFiltersIntegration().processEvent;
  if (!processEvent) {
    throw new Error('eventFiltersIntegration has no processEvent');
  }
  return (await processEvent(event, {}, client)) !== null;
}

// Event shape as these errors arrive in production: the injected script runs
// as "global code" at line 1 of the page URL, same as an inline app script.
function pageEvent(type: string, value: string): SentryEvent {
  return {
    exception: {
      values: [
        {
          type,
          value,
          stacktrace: {
            frames: [
              {
                filename: 'https://community.braket.gay/events',
                function: 'global code',
                lineno: 1,
              },
            ],
          },
        },
      ],
    },
  };
}

describe('INJECTED_SCRIPT_ERRORS', () => {
  it.each([
    // COMMUNITY-1Y, 6W, 7C: Brave iOS
    [
      'TypeError',
      "undefined is not an object (evaluating 'window.__firefox__.reader')",
    ],
    [
      'TypeError',
      "undefined is not an object (evaluating 'window.__firefox__.refresh_youtube_quality_BC01DD59E9C44EEF973245DF122193FC')",
    ],
    [
      'TypeError',
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
    ],
    // COMMUNITY-1Z, 6X: Brave iOS
    ['ReferenceError', "Can't find variable: __firefox__"],
    ['ReferenceError', "Can't find variable: DarkReader"],
    // COMMUNITY-39: Instagram in-app browser, iOS
    [
      'TypeError',
      "undefined is not an object (evaluating 'window.webkit.messageHandlers')",
    ],
  ])('drops %s: %s', async (type, value) => {
    await expect(isReported(pageEvent(type, value))).resolves.toBe(false);
  });

  it('drops the Instagram Android webview bridge error (COMMUNITY-3E)', async () => {
    const event: SentryEvent = {
      exception: {
        values: [
          {
            type: 'Error',
            value: 'Error invoking postMessage: Java object is gone',
            stacktrace: {
              frames: [
                {
                  filename: 'iabjs://navigation_performance_logger_android',
                  function: 'sendDataToNative',
                  lineno: 1,
                },
              ],
            },
          },
        ],
      },
    };

    await expect(isReported(event)).resolves.toBe(false);
  });

  it.each([
    // Same generic shapes as the injected errors, but from app code.
    ['TypeError', "undefined is not an object (evaluating 'e.reader')"],
    ['TypeError', "undefined is not an object (evaluating 'this.reader.read')"],
    ['TypeError', "undefined is not an object (evaluating 'window.webkit')"],
    [
      'TypeError',
      "undefined is not an object (evaluating 't.selectedAddress')",
    ],
    ['ReferenceError', "Can't find variable: Stripe"],
    ['ReferenceError', "Can't find variable: __braket_runtime__"],
    ['Error', 'Error invoking postMessage: DataCloneError'],
    // Mentions an injected global without being the engine's own message.
    ['Error', 'reader mode bridge __firefox__ is unavailable'],
    ['TypeError', "undefined is not an object (evaluating 'e.__firefox__')"],
  ])('still reports %s: %s', async (type, value) => {
    await expect(isReported(pageEvent(type, value))).resolves.toBe(true);
  });
});
