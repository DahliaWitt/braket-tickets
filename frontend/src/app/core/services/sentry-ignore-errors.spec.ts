import {
  BrowserClient,
  close,
  defaultStackParser,
  eventFiltersIntegration,
  makeFetchTransport,
} from '@sentry/angular';
import {describe, expect, it, vi} from 'vitest';
import {INJECTED_SCRIPT_ERRORS} from './sentry-ignore-errors';
import {handleSentryError} from './sentry-loader';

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

  it.each([
    // One near miss per way an entry could be loosened: a shortened path, a
    // bare "Can't find variable:", and a bare injected-global name.
    ['TypeError', "undefined is not an object (evaluating 'window.webkit')"],
    ['ReferenceError', "Can't find variable: Stripe"],
    ['TypeError', "undefined is not an object (evaluating 'e.__firefox__')"],
  ])('still reports %s: %s', async (type, value) => {
    await expect(isReported(pageEvent(type, value))).resolves.toBe(true);
  });
});

// sentry-loader.spec.ts mocks the SDK. This runs the loader against the real one.
describe('handleSentryError with the real SDK', () => {
  it('sends the error through the tunnel without the email in the page address', async () => {
    const send = vi.fn((_url: string, _init: {body: string | Uint8Array}) =>
      Promise.resolve(new Response('{}')),
    );
    vi.stubGlobal('fetch', send);
    window.history.replaceState(
      null,
      '',
      '/privacy?email=person%40example.com&filter=keep',
    );

    try {
      await expect(
        handleSentryError(new Error('boom'), {
          enableSentry: true,
          sentryDsn: 'https://examplePublicKey@o0.ingest.us.sentry.io/0',
          enableSentryReplay: false,
          sentryEnvironment: 'test',
          sentryReplaySessionSampleRate: 0,
          sentryReplayOnErrorSampleRate: 0,
        }),
      ).resolves.toBe(true);
      await close(2_000);
    } finally {
      vi.unstubAllGlobals();
      window.history.replaceState(null, '', '/');
    }

    const report = send.mock.calls
      .filter(([url]) => url === '/monitor')
      .map(([, {body}]) =>
        typeof body === 'string' ? body : new TextDecoder().decode(body),
      )
      .find((body) => body.includes('"type":"event"'));
    expect(report).toContain('"value":"boom"');
    expect(report).toContain('/privacy?email=[Filtered]&filter=keep');
    expect(report).not.toContain('person');
  });
});
