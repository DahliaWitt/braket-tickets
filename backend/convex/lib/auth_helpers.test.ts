import {ConvexError} from 'convex/values';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const adapterFindOneMock = vi.hoisted(() => vi.fn());

type QueryUser = {
  _id: string;
  email?: string;
  betterAuthUserId?: string;
};

type FakeIdentity = {
  subject?: unknown;
  sessionId?: unknown;
} | null;

function makeAsyncIterable<T>(items: ReadonlyArray<T>): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) {
        yield item;
      }
    },
  };
}

function makeCtx(args: {
  identity?: FakeIdentity;
  betterAuthMatches?: ReadonlyArray<QueryUser>;
  emailMatches?: ReadonlyArray<QueryUser>;
}) {
  return {
    auth: {
      getUserIdentity: vi.fn().mockResolvedValue(args.identity ?? null),
    },
    db: {
      query: (table: string) => {
        if (table !== 'users') {
          throw new Error(`Unexpected table ${table}`);
        }

        return {
          withIndex: (index: string) => {
            if (index === 'by_betterAuthUserId') {
              return makeAsyncIterable(args.betterAuthMatches ?? []);
            }
            if (index === 'email') {
              return makeAsyncIterable(args.emailMatches ?? []);
            }
            throw new Error(`Unexpected index ${index}`);
          },
        };
      },
    },
  };
}

function makeActionCtx(identity: FakeIdentity) {
  return {
    auth: {
      getUserIdentity: vi.fn().mockResolvedValue(identity),
    },
  };
}

const originalVitest = process.env.VITEST;

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock('./auth_identity');
  vi.doUnmock('./auth_helpers');
  vi.doMock('./better_auth_adapter', () => ({
    adapterFindOne: adapterFindOneMock,
  }));
  adapterFindOneMock.mockReset();
  delete process.env.VITEST;
});

afterEach(() => {
  vi.useRealTimers();
  if (originalVitest === undefined) {
    delete process.env.VITEST;
  } else {
    process.env.VITEST = originalVitest;
  }
});

describe('auth_identity session validation', () => {
  it('validates session with a single static-arg adapterFindOne query and returns the linked app user', async () => {
    const now = 1_750_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-1',
      expiresAt: now + 60_000,
    });

    const {getAuthUserId} = await import('./auth_identity');
    const ctx = makeCtx({
      identity: {subject: 'ba-user-1', sessionId: 'session-1'},
      betterAuthMatches: [
        {
          _id: 'user-1',
          email: 'person@example.com',
          betterAuthUserId: 'ba-user-1',
        },
      ],
    });

    const userId = await getAuthUserId(ctx as never);

    expect(userId).toBe('user-1');
    expect(adapterFindOneMock).toHaveBeenCalledTimes(1);
    expect(adapterFindOneMock).toHaveBeenCalledWith(ctx, {
      model: 'session',
      where: [{field: '_id', value: 'session-1'}],
    });
  });

  it('does not fall back to an unlinked email-matched app user', async () => {
    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-1',
      expiresAt: Date.now() + 60_000,
    });

    const {getAuthUserId} = await import('./auth_identity');

    const userId = await getAuthUserId(
      makeCtx({
        identity: {subject: 'ba-user-1', sessionId: 'session-1'},
        betterAuthMatches: [],
        emailMatches: [
          {
            _id: 'user-1',
            email: 'person@example.com',
          },
        ],
      }) as never,
    );

    expect(userId).toBeNull();
  });

  it('returns null without querying the adapter when sessionId is missing or empty', async () => {
    const {getAuthUser, getAuthUserInAction} = await import('./auth_identity');

    for (const identity of [
      null,
      {subject: 'ba-user-1'},
      {subject: 'ba-user-1', sessionId: ''},
      {subject: 'ba-user-1', sessionId: 123},
      {subject: '', sessionId: 'session-1'},
    ]) {
      const user = await getAuthUser(makeCtx({identity}) as never);
      const actionUser = await getAuthUserInAction(
        makeActionCtx(identity) as never,
      );
      expect(user).toBeNull();
      expect(actionUser).toBeNull();
    }

    expect(adapterFindOneMock).not.toHaveBeenCalled();
  });

  it('returns null when the session row does not exist', async () => {
    adapterFindOneMock.mockResolvedValue(null);

    const {getAuthUser, getAuthUserInAction} = await import('./auth_identity');
    const identity = {subject: 'ba-user-1', sessionId: 'missing-session'};

    expect(
      await getAuthUser(
        makeCtx({
          identity,
          betterAuthMatches: [{_id: 'user-1', betterAuthUserId: 'ba-user-1'}],
        }) as never,
      ),
    ).toBeNull();
    expect(
      await getAuthUserInAction(makeActionCtx(identity) as never),
    ).toBeNull();
  });

  it('returns null when the session expiresAt is at or before now', async () => {
    const now = 1_750_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const {getAuthUser, getAuthUserInAction} = await import('./auth_identity');
    const identity = {subject: 'ba-user-1', sessionId: 'session-1'};

    for (const expiresAt of [
      now - 1,
      now,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      undefined,
      'not-a-number',
    ]) {
      adapterFindOneMock.mockResolvedValue({
        _id: 'session-1',
        userId: 'ba-user-1',
        expiresAt,
      });

      expect(
        await getAuthUser(
          makeCtx({
            identity,
            betterAuthMatches: [{_id: 'user-1', betterAuthUserId: 'ba-user-1'}],
          }) as never,
        ),
      ).toBeNull();
      expect(
        await getAuthUserInAction(makeActionCtx(identity) as never),
      ).toBeNull();
    }
  });

  it('returns null when session.userId does not match identity.subject', async () => {
    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-other',
      expiresAt: Date.now() + 60_000,
    });

    const {getAuthUser, getAuthUserInAction} = await import('./auth_identity');
    const identity = {subject: 'ba-user-1', sessionId: 'session-1'};

    expect(
      await getAuthUser(
        makeCtx({
          identity,
          betterAuthMatches: [{_id: 'user-1', betterAuthUserId: 'ba-user-1'}],
        }) as never,
      ),
    ).toBeNull();
    expect(
      await getAuthUserInAction(makeActionCtx(identity) as never),
    ).toBeNull();
  });

  it('throws AUTH_IDENTITY_COLLISION when multiple app users share a Better Auth user id', async () => {
    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-1',
      expiresAt: Date.now() + 60_000,
    });

    const {getAuthUser} = await import('./auth_identity');

    let caught: unknown;
    try {
      await getAuthUser(
        makeCtx({
          identity: {subject: 'ba-user-1', sessionId: 'session-1'},
          betterAuthMatches: [
            {_id: 'user-1', betterAuthUserId: 'ba-user-1'},
            {_id: 'user-2', betterAuthUserId: 'ba-user-1'},
          ],
        }) as never,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConvexError);
    expect(
      (caught as ConvexError<{code: string; message: string}>).data,
    ).toMatchObject({
      code: 'AUTH_IDENTITY_COLLISION',
    });
    expect(
      (caught as ConvexError<{code: string; message: string}>).data.message,
    ).not.toContain('ba-user-1');
  });

  it('returns {_id} in getAuthUserInAction for a valid session', async () => {
    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-1',
      expiresAt: Date.now() + 60_000,
    });

    const {getAuthUserInAction} = await import('./auth_identity');
    const ctx = makeActionCtx({subject: 'ba-user-1', sessionId: 'session-1'});

    const authUser = await getAuthUserInAction(ctx as never);

    expect(authUser).toEqual({_id: 'ba-user-1'});
    expect(adapterFindOneMock).toHaveBeenCalledTimes(1);
    expect(adapterFindOneMock).toHaveBeenCalledWith(ctx, {
      model: 'session',
      where: [{field: '_id', value: 'session-1'}],
    });
  });
});

describe('requireUser and auth_helpers compatibility re-exports', () => {
  it('returns the linked app user document via auth_helpers re-export', async () => {
    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-1',
      expiresAt: Date.now() + 60_000,
    });
    const {requireUser} = await import('./auth_helpers');

    const user = await requireUser(
      makeCtx({
        identity: {subject: 'ba-user-1', sessionId: 'session-1'},
        betterAuthMatches: [
          {
            _id: 'user-1',
            email: 'a@example.com',
            betterAuthUserId: 'ba-user-1',
          },
        ],
      }) as never,
    );

    expect(user).toMatchObject({_id: 'user-1'});
  });

  it('throws UNAUTHENTICATED when no linked app user exists', async () => {
    adapterFindOneMock.mockResolvedValue({
      _id: 'session-1',
      userId: 'ba-user-1',
      expiresAt: Date.now() + 60_000,
    });
    const {requireUser} = await import('./auth_helpers');

    let caught: unknown;
    try {
      await requireUser(
        makeCtx({
          identity: {subject: 'ba-user-1', sessionId: 'session-1'},
          betterAuthMatches: [],
        }) as never,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConvexError);
    expect((caught as ConvexError<{code: string}>).data).toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});
