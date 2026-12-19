import {afterEach, describe, expect, it, vi} from 'vitest';
import {APIError} from 'better-auth/api';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {authComponent} from '../lib/better_auth';
import {convexTest} from '../setup.testing';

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

describe('set password rollout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it('sets the password through the V2 action and records the audit entry', async () => {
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
    expect(await passwordCreatedAuditCount(t, userId)).toBe(1);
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
