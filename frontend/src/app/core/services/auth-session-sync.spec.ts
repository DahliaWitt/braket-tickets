import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {logger} from '@/utils/logger';
import {AuthSessionSync} from './auth-session-sync';

describe('AuthSessionSync', () => {
  let onLogin: ReturnType<typeof vi.fn>;
  let onLogout: ReturnType<typeof vi.fn>;
  let capturedOnMessage: ((event: MessageEvent) => void) | null;
  let postMessage: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    onLogin = vi.fn();
    onLogout = vi.fn();
    capturedOnMessage = null;
    postMessage = vi.fn();
    close = vi.fn();

    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'BroadcastChannel',
      class MockBroadcastChannel {
        constructor(_name: string) {
          Object.defineProperty(this, 'onmessage', {
            configurable: true,
            get: () => capturedOnMessage,
            set: (handler: ((event: MessageEvent) => void) | null) => {
              capturedOnMessage = handler;
            },
          });
        }

        postMessage = postMessage;
        close = close;
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function createSync(): AuthSessionSync {
    return new AuthSessionSync({
      onLogin: onLogin as unknown as () => void,
      onLogout: onLogout as unknown as () => void,
    });
  }

  function dispatchMessage(data: unknown): void {
    expect(capturedOnMessage).not.toBeNull();
    capturedOnMessage?.({data} as MessageEvent);
  }

  it.each([
    ['a plain string', 'LOGIN', 'string'],
    ['null', null, 'object'],
    ['an object missing the type field', {foo: 'bar'}, 'object'],
    ['an object with an unknown type', {type: 'INVALID'}, 'object'],
  ])('rejects %s and logs its runtime type', (_label, message, runtimeType) => {
    createSync();

    dispatchMessage(message);

    expect(onLogin).not.toHaveBeenCalled();
    expect(onLogout).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[AuthService] Rejected invalid BroadcastChannel message:',
      runtimeType,
    );
  });

  it('broadcasts session changes and tears the channel down cleanly', () => {
    const sync = createSync();

    sync.broadcast('LOGIN');
    sync.disconnect();

    expect(postMessage).toHaveBeenCalledWith({type: 'LOGIN'});
    expect(close).toHaveBeenCalledTimes(1);
    expect(capturedOnMessage).toBeNull();
  });
});
