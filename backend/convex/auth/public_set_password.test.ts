import {afterEach, describe, expect, it, vi} from 'vitest';
import {APIError} from 'better-auth/api';
import {register as registerBetterAuth} from '@convex-dev/better-auth/test';
import {api, components} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import * as audit from '../lib/admin_audit_log';
import {authComponent} from '../lib/better_auth';
import {adapterFindOne} from '../lib/better_auth_adapter';
import {convexTest} from '../setup.testing';

vi.unmock('../lib/better_auth');

async function createUser(
  t: ReturnType<typeof convexTest>,
  email: string,
): Promise<Id<'users'>> {
  return (await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Social Only User',
    email,
  })) as Id<'users'>;
}

function mockSetPassword(setPassword: ReturnType<typeof vi.fn>): void {
  vi.spyOn(authComponent, 'getAuth').mockResolvedValue({
    auth: {api: {setPassword}} as never,
    headers: new Headers(),
  });
}

async function passwordCreatedAuditCount(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
): Promise<number> {
  return await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('adminAuditLogs')
      .withIndex('by_adminId', (q) => q.eq('adminId', userId))
      .collect();
    return rows.filter((row) => row.action === 'account.password.created')
      .length;
  });
}

async function createSocialSession(
  t: ReturnType<typeof convexTest>,
  operation: 'create' | 'update',
) {
  registerBetterAuth(t);
  const email = 'social@example.com';
  const name = 'Social User';
  const now = Date.now();
  const timestamps = {createdAt: now, updatedAt: now};
  const adapter = components.betterAuth.adapter;
  const {authId, sessionId} = await t.run(async (ctx) => {
    const user = await ctx.runMutation(adapter.create, {
      input: {
        model: 'user',
        data: {...timestamps, email, name, emailVerified: true},
      },
    });
    const authId = String(user._id);
    await ctx.runMutation(adapter.create, {
      input: {
        model: 'account',
        data: {
          ...timestamps,
          userId: authId,
          providerId: 'google',
          accountId: 'social-id',
        },
      },
    });
    if (operation === 'update') {
      await ctx.runMutation(adapter.create, {
        input: {
          model: 'account',
          data: {
            ...timestamps,
            userId: authId,
            providerId: 'credential',
            accountId: authId,
          },
        },
      });
    }
    const session = await ctx.runMutation(adapter.create, {
      input: {
        model: 'session',
        data: {
          ...timestamps,
          userId: authId,
          token: 'test-session',
          expiresAt: now + 60_000,
        },
      },
    });
    return {authId, sessionId: String(session._id)};
  });
  const userId = await t.mutation(api.testing.users.createUserDirectly, {
    email,
    name,
    betterAuthUserId: authId,
    authEmailVerified: true,
    termsAcceptedAt: now,
  });
  const asUser = t.withIdentity({subject: userId, sessionId});
  return {authId, userId, asUser};
}

describe('set password rollout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(['create', 'update'] as const)(
    'rolls back the credential %s when the password audit fails',
    async (operation) => {
      vi.stubEnv('CONVEX_SITE_URL', 'http://127.0.0.1:3210');
      const t = convexTest();
      const {authId, userId, asUser} = await createSocialSession(t, operation);
      const setPassword = () =>
        asUser.action(api.auth.public.setPasswordV2, {
          newPassword: 'new-password-456',
        });
      const credentialState = () =>
        t.run(async (ctx) => {
          const account = await adapterFindOne(ctx, {
            model: 'account',
            where: [
              {field: 'userId', value: authId},
              {field: 'providerId', value: 'credential'},
            ],
          });
          return {exists: !!account, hasPassword: !!account?.['password']};
        });
      const write = vi
        .spyOn(audit, 'insertAdminAuditLog')
        .mockRejectedValueOnce(new Error('audit unavailable'));
      await expect(setPassword()).rejects.toThrow(
        'Unable to set password right now.',
      );
      expect(write).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'account.password.created',
          adminId: userId,
        }),
      );
      expect(await credentialState()).toEqual({
        exists: operation === 'update',
        hasPassword: false,
      });
      expect(await passwordCreatedAuditCount(t, userId)).toBe(0);

      await expect(setPassword()).resolves.toBeNull();
      expect(await credentialState()).toEqual({
        exists: true,
        hasPassword: true,
      });
      expect(await passwordCreatedAuditCount(t, userId)).toBe(1);
      await asUser.action(api.auth.public.changePasswordV2, {
        currentPassword: 'new-password-456',
        newPassword: 'replacement-password-789',
      });
      expect(await passwordCreatedAuditCount(t, userId)).toBe(1);
    },
  );

  it('keeps the legacy mutation addressable but fails closed for stale clients', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'legacy-set-password@example.com');
    const setPassword = vi.fn().mockResolvedValue({status: true});
    mockSetPassword(setPassword);

    await expect(
      t.withIdentity({subject: userId}).mutation(api.auth.public.setPassword, {
        newPassword: 'new-password-456',
      }),
    ).rejects.toThrow('Refresh this page before adding a password');
    expect(setPassword).not.toHaveBeenCalled();
  });

  it('passes the new password and session headers to Better Auth', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'action-set-password@example.com');
    const setPassword = vi.fn().mockResolvedValue({status: true});
    mockSetPassword(setPassword);

    const result = await t
      .withIdentity({subject: userId})
      .action(api.auth.public.setPasswordV2, {
        newPassword: 'new-password-456',
      });

    expect(result).toBeNull();
    expect(setPassword).toHaveBeenCalledWith({
      body: {newPassword: 'new-password-456'},
      headers: expect.any(Headers),
    });
  });

  it('rejects unauthenticated V2 calls before invoking Better Auth', async () => {
    const t = convexTest();
    const setPassword = vi.fn().mockResolvedValue({status: true});
    mockSetPassword(setPassword);

    await expect(
      t.action(api.auth.public.setPasswordV2, {
        newPassword: 'new-password-456',
      }),
    ).rejects.toThrow('Unauthenticated');
    expect(setPassword).not.toHaveBeenCalled();
  });

  it('maps Better Auth failures, skips the audit entry, and charges the rate limit', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'failed-set-password@example.com');
    const setPassword = vi.fn().mockRejectedValue(
      APIError.from('BAD_REQUEST', {
        code: 'PASSWORD_ALREADY_SET',
        message: 'User already has a password set',
      }),
    );
    mockSetPassword(setPassword);
    const asUser = t.withIdentity({subject: userId});
    const args = {newPassword: 'new-password-456'};

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        asUser.action(api.auth.public.setPasswordV2, args),
      ).rejects.toThrow('Unable to set password right now.');
    }

    await expect(
      asUser.action(api.auth.public.setPasswordV2, args),
    ).rejects.toThrow('RateLimited');
    expect(setPassword).toHaveBeenCalledTimes(3);
    expect(await passwordCreatedAuditCount(t, userId)).toBe(0);
  });
});
