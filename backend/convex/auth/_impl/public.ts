import type {ActionCtx, MutationCtx} from '../../_generated/server';
import {internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {
  authComponent,
  buildFrontendCallbackUrl,
  createAuth,
  getSocialSignupCompletionRequired,
} from '../../lib/better_auth';
import {adapterFindOne} from '../../lib/better_auth_adapter';
import {hasConfiguredCriticalEmailCredentials} from '../../lib/email_delivery_mode';
import {isTestEnvironment} from '../../lib/environment';
import type {AdminAuditAction} from '../../lib/admin_audit_actions';
import {
  findConflictingEmailOwner,
  lookupUserByNormalizedEmail,
  requireUser,
} from '../../lib/auth_identity';
import {insertAdminAuditLog} from '../../lib/admin_audit_log';
import {throwAppError, throwUnauthenticated} from '../../lib/errors';
import {
  mapEmailChangeError,
  mapLinkAccountError,
  mapSetPasswordError,
  mapUnlinkAccountError,
} from './auth_error_map';
import {rateLimiter} from '../../lib/rate_limits';
import {
  MAX_CALLBACK_URL_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_PASSWORD_LENGTH,
  normalizeEmail,
  validateStringLength,
} from '../../lib/validation';

type SocialProvider = 'google' | 'discord';
type SocialSyncBlockedReason =
  'provider_email_missing' | 'provider_email_unverified';

function buildSocialLinkCallbackUrl(
  provider: SocialProvider,
  requestedCallbackUrl?: string,
): string {
  const callbackUrl = new URL(
    buildFrontendCallbackUrl(requestedCallbackUrl, '/confirm/social-link'),
  );
  callbackUrl.searchParams.set('provider', provider);
  return callbackUrl.toString();
}

async function insertAuthAuditLog(
  ctx: Parameters<typeof insertAdminAuditLog>[0],
  userId: Parameters<typeof insertAdminAuditLog>[1]['adminId'],
  action: AdminAuditAction,
  source: string,
  reason?: string,
): Promise<void> {
  await insertAdminAuditLog(ctx, {
    adminId: userId,
    action,
    source,
    ...(reason ? {reason} : {}),
  });
}

/**
 * Applies a Better Auth error mapper (code-first, message-fallback; see
 * `./auth_error_map`) to an unknown thrown error and throws the resulting
 * AppError — replacing the repeated
 * `catch (err) → err instanceof Error ? … : String(err) → throwAppError(…)`
 * boilerplate across auth handlers.
 */
function mapAndThrowAuthError(
  code: string,
  mapper: (error: unknown) => string,
  error: unknown,
): never {
  throwAppError(code, mapper(error));
}

export async function syncCurrentUserHandler(ctx: MutationCtx): Promise<{
  status: 'synced' | 'blocked';
  reason?: SocialSyncBlockedReason;
  requiresSocialSignupCompletion?: boolean;
}> {
  // Rate limiting not applied here because callback-driven auth completion can run
  // before the Convex identity is fully established. Using the provider email as key
  // would allow attackers to exhaust another user's bucket. Better Auth's own
  // session throttling provides upstream protection.
  const betterAuthUser = await authComponent.safeGetAuthUser(ctx);
  if (!betterAuthUser?._id) {
    throwUnauthenticated();
  }

  const blockedReason: SocialSyncBlockedReason | null = !betterAuthUser.email
    ? 'provider_email_missing'
    : betterAuthUser.emailVerified !== true
      ? 'provider_email_unverified'
      : null;

  if (blockedReason) {
    const normalizedEmail = betterAuthUser.email
      ? normalizeEmail(betterAuthUser.email)
      : null;

    if (normalizedEmail) {
      const {user: appUser} = await lookupUserByNormalizedEmail(
        ctx,
        normalizedEmail,
      );
      if (appUser) {
        await insertAuthAuditLog(
          {db: ctx.db},
          appUser._id,
          'auth.social_signin.blocked',
          'social_callback',
          blockedReason,
        );
      }
    }

    return {
      status: 'blocked',
      reason: blockedReason,
    };
  }

  const syncResult = await ctx.runMutation(internal.auth.sync.syncUser, {
    betterAuthUserId: betterAuthUser._id,
    email: normalizeEmail(betterAuthUser.email),
    name: betterAuthUser.name ?? undefined,
    image: betterAuthUser.image ?? undefined,
    authEmailVerified: true,
    socialSignupCompletionRequired: await getSocialSignupCompletionRequired(
      ctx,
      betterAuthUser._id,
    ),
  });

  return {
    status: 'synced',
    requiresSocialSignupCompletion: syncResult.requiresSocialSignupCompletion,
  };
}

export async function completeSocialSignupOnboardingHandler(
  ctx: MutationCtx,
): Promise<null> {
  const {
    _id: userId,
    socialSignupCompletionRequired,
    termsAcceptedAt,
  } = await requireUser(ctx);
  await rateLimiter.limit(ctx, 'completeSocialSignupOnboarding', {
    key: userId,
    throws: true,
  });

  if (!termsAcceptedAt) {
    await ctx.db.patch('users', userId, {
      termsAcceptedAt: Date.now(),
      socialSignupCompletionRequired: false,
    });
    await insertAuthAuditLog(
      {db: ctx.db},
      userId,
      'auth.social_signup.completed',
      'social_signup_completion',
    );
  } else if (socialSignupCompletionRequired) {
    await ctx.db.patch('users', userId, {
      socialSignupCompletionRequired: false,
    });
  }

  return null;
}

type ChangePasswordArgs = {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions?: boolean;
};

function validateChangePasswordArgs(args: ChangePasswordArgs): void {
  validateStringLength(
    args.currentPassword,
    'Current password',
    MAX_PASSWORD_LENGTH,
  );
  validateStringLength(args.newPassword, 'New password', MAX_PASSWORD_LENGTH);
}

async function changePasswordWithBetterAuth(
  ctx: MutationCtx | ActionCtx,
  args: ChangePasswordArgs,
): Promise<null> {
  const {auth, headers} = await authComponent.getAuth(createAuth, ctx);
  const result = await auth.api.changePassword({
    body: {
      currentPassword: args.currentPassword,
      newPassword: args.newPassword,
      revokeOtherSessions: args.revokeOtherSessions ?? true,
    },
    headers,
  });

  if (!result) {
    throwAppError('AUTH_PASSWORD_CHANGE_FAILED', 'Failed to change password');
  }
  return null;
}

export async function changePasswordHandler(
  ctx: MutationCtx,
  args: ChangePasswordArgs,
): Promise<null> {
  validateChangePasswordArgs(args);
  await requireUser(ctx);

  // A mutation cannot durably consume the rate-limit attempt and then surface
  // Better Auth's wrong-current-password error: throwing rolls the whole
  // transaction back, including the limiter write. Keep the legacy function
  // path present for stale generated clients, but fail closed before password
  // verification so it cannot bypass the V2 action's committed rate limit.
  throwAppError(
    'AUTH_PASSWORD_CHANGE_CLIENT_UPDATE_REQUIRED',
    'Refresh this page before changing your password',
  );
}

export async function changePasswordV2Handler(
  ctx: ActionCtx,
  args: ChangePasswordArgs,
): Promise<null> {
  validateChangePasswordArgs(args);

  const userId = await ctx.runQuery(
    internal.lib.auth_helpers.getAuthUserIdInternal,
    {},
  );
  if (!userId) {
    throwUnauthenticated();
  }

  await ctx.runMutation(internal.auth.public.applyChangePasswordRateLimit, {
    userId,
  });

  return await changePasswordWithBetterAuth(ctx, args);
}

export async function linkSocialAccountHandler(
  ctx: MutationCtx,
  args: {
    provider: SocialProvider;
    callbackURL?: string;
  },
): Promise<{url: string}> {
  const appUser = await requireUser(ctx);
  const userId = appUser._id;
  await rateLimiter.limit(ctx, 'linkSocialAccount', {
    key: userId,
    throws: true,
  });
  if (args.callbackURL) {
    validateStringLength(
      args.callbackURL,
      'Callback URL',
      MAX_CALLBACK_URL_LENGTH,
    );
  }

  try {
    const {auth, headers} = await authComponent.getAuth(createAuth, ctx);
    const callbackURL = buildSocialLinkCallbackUrl(
      args.provider,
      args.callbackURL,
    );
    const result = await auth.api.linkSocialAccount({
      body: {
        provider: args.provider,
        callbackURL,
        errorCallbackURL: callbackURL,
      },
      headers,
    });

    if (!result?.url) {
      throw new Error('Provider link URL was not returned');
    }

    return {url: result.url};
  } catch (err: unknown) {
    mapAndThrowAuthError('AUTH_LINK_ACCOUNT_FAILED', mapLinkAccountError, err);
  }
}

export async function unlinkSocialAccountHandler(
  ctx: MutationCtx,
  args: {
    provider: SocialProvider;
    accountId?: string;
  },
): Promise<null> {
  const {_id: userId} = await requireUser(ctx);
  await rateLimiter.limit(ctx, 'unlinkAccount', {key: userId, throws: true});

  try {
    const {auth, headers} = await authComponent.getAuth(createAuth, ctx);
    const accounts = await auth.api.listUserAccounts({headers});
    const targetAccount = accounts.find(
      (account) =>
        account.providerId === args.provider &&
        (!args.accountId ||
          account.accountId === args.accountId ||
          account.id === args.accountId),
    );
    if (!targetAccount) {
      throw new Error('Account not found');
    }

    await auth.api.unlinkAccount({
      body: {
        accountId: targetAccount.id,
      },
      headers,
    });

    await insertAuthAuditLog(
      {db: ctx.db},
      userId,
      'account.provider.unlinked',
      'account_settings',
      args.provider,
    );

    return null;
  } catch (err: unknown) {
    mapAndThrowAuthError(
      'AUTH_UNLINK_ACCOUNT_FAILED',
      mapUnlinkAccountError,
      err,
    );
  }
}

export async function setPasswordHandler(
  ctx: MutationCtx,
  args: {
    newPassword: string;
  },
): Promise<null> {
  validateStringLength(args.newPassword, 'New password', MAX_PASSWORD_LENGTH);
  await requireUser(ctx);

  // Better Auth hashes the new password with scrypt. Queries and mutations
  // bundle the pure-JS scrypt fallback and have a one-second execution
  // budget, which the hash exceeds in production. Keep the legacy function
  // path present for stale generated clients, but fail closed with a refresh
  // instruction instead of a timeout; only setPasswordV2 sets passwords.
  throwAppError(
    'AUTH_SET_PASSWORD_CLIENT_UPDATE_REQUIRED',
    'Refresh this page before adding a password',
  );
}

/**
 * Runs the transactional preconditions for setPasswordV2: resolves the
 * caller, charges the per-user rate limit, and enforces the social-signup
 * terms gate. Returns the app user id for the audit log.
 */
export async function prepareSetPasswordHandler(
  ctx: MutationCtx,
): Promise<Id<'users'>> {
  const {_id: userId, socialSignupCompletionRequired} = await requireUser(ctx);
  await rateLimiter.limit(ctx, 'setPassword', {key: userId, throws: true});

  // Adding a credential account fires the Better Auth account.onCreate
  // trigger, whose sync treats "credential account exists" as onboarding
  // complete. Refuse until completeSocialSignupOnboarding has stamped terms
  // acceptance, so a direct API call cannot skip the terms gate.
  if (socialSignupCompletionRequired === true) {
    throwAppError(
      'AUTH_SET_PASSWORD_FAILED',
      'Finish signing up before adding a password.',
    );
  }

  return userId;
}

export async function recordPasswordCreatedHandler(
  ctx: MutationCtx,
  args: {userId: Id<'users'>},
): Promise<null> {
  await insertAuthAuditLog(
    {db: ctx.db},
    args.userId,
    'account.password.created',
    'account_settings',
  );
  return null;
}

export async function setPasswordV2Handler(
  ctx: ActionCtx,
  args: {
    newPassword: string;
  },
): Promise<null> {
  validateStringLength(args.newPassword, 'New password', MAX_PASSWORD_LENGTH);

  // Commits before the hash runs, so a failed Better Auth call still counts
  // against the limit. The limit exists to cap scrypt work per user.
  const userId = await ctx.runMutation(
    internal.auth.public.prepareSetPassword,
    {},
  );

  try {
    const {auth, headers} = await authComponent.getAuth(createAuth, ctx);
    const result = await auth.api.setPassword({
      body: {
        newPassword: args.newPassword,
      },
      headers,
    });

    if (!result) {
      throw new Error('Failed to set password');
    }
  } catch (err: unknown) {
    mapAndThrowAuthError('AUTH_SET_PASSWORD_FAILED', mapSetPasswordError, err);
  }

  await ctx.runMutation(internal.auth.public.recordPasswordCreated, {userId});
  return null;
}

export async function cancelEmailChangeHandler(
  ctx: MutationCtx,
): Promise<null> {
  const {_id: userId, pendingEmail} = await requireUser(ctx);

  await rateLimiter.limit(ctx, 'cancelEmailChange', {
    key: userId,
    throws: true,
  });

  if (!pendingEmail) {
    // Nothing to cancel — return without writing to DB or audit log.
    return null;
  }

  await ctx.db.patch('users', userId, {
    pendingEmail: undefined,
  });

  await insertAdminAuditLog(
    {db: ctx.db, meta: ctx.meta},
    {
      adminId: userId,
      action: 'account.email_change.cancelled',
      source: 'account_settings',
    },
  );

  return null;
}

export async function requestEmailChangeHandler(
  ctx: MutationCtx,
  args: {
    newEmail: string;
    callbackURL?: string;
  },
): Promise<{success: boolean; message?: string}> {
  validateStringLength(args.newEmail, 'Email', MAX_EMAIL_LENGTH);
  if (args.callbackURL) {
    validateStringLength(
      args.callbackURL,
      'Callback URL',
      MAX_CALLBACK_URL_LENGTH,
    );
  }

  const appUser = await requireUser(ctx);
  const userId = appUser._id;
  await rateLimiter.limit(ctx, 'requestEmailChange', {
    key: userId,
    throws: true,
  });

  await insertAdminAuditLog(
    {db: ctx.db, meta: ctx.meta},
    {
      adminId: userId,
      action: 'account.email_change.requested',
      source: 'account_settings',
    },
  );

  const fail = async (
    message: string,
  ): Promise<{success: false; message: string}> => {
    await insertAdminAuditLog(
      {db: ctx.db, meta: ctx.meta},
      {
        adminId: userId,
        action: 'account.email_change.failed',
        source: 'account_settings',
      },
    );
    return {success: false, message};
  };

  const normalizedCurrentEmail = appUser.email
    ? normalizeEmail(appUser.email)
    : null;
  const normalizedNewEmail = normalizeEmail(args.newEmail);

  if (!normalizedNewEmail.includes('@')) {
    return await fail('Please enter a valid email address');
  }

  if (normalizedCurrentEmail && normalizedNewEmail === normalizedCurrentEmail) {
    return await fail('New email must be different from current email');
  }

  const exactConflict = await findConflictingEmailOwner(
    ctx,
    normalizedNewEmail,
    userId,
  );

  if (exactConflict) {
    return await fail('Email address already in use');
  }

  // Better Auth 1.7 returns `{status: true}` without sending mail when the
  // target email already exists in its `user` table (for example, an
  // unverified signup not yet synced to app `users`). Reject before setting
  // `pendingEmail` so the account never gets stuck waiting for an email that
  // will never arrive.
  const existingBetterAuthUser = await adapterFindOne(ctx, {
    model: 'user',
    where: [{field: 'email', operator: 'eq', value: normalizedNewEmail}],
  });
  const existingBetterAuthUserId =
    typeof existingBetterAuthUser?.['_id'] === 'string'
      ? existingBetterAuthUser['_id']
      : typeof existingBetterAuthUser?.['id'] === 'string'
        ? existingBetterAuthUser['id']
        : null;
  if (
    existingBetterAuthUser &&
    (!appUser.betterAuthUserId ||
      existingBetterAuthUserId !== appUser.betterAuthUserId)
  ) {
    return await fail('Email address already in use');
  }

  // Better Auth 1.7 runs sendChangeEmailConfirmation inside
  // runInBackgroundOrAwait, which logs and swallows thrown errors instead of
  // rejecting auth.api.changeEmail. Fail closed before patching pendingEmail
  // when critical email delivery is unconfigured so pendingEmail never gets
  // stuck with a false verification_queued audit entry.
  if (!isTestEnvironment() && !hasConfiguredCriticalEmailCredentials()) {
    return await fail('Email change is currently unavailable');
  }

  await ctx.db.patch('users', userId, {
    pendingEmail: normalizedNewEmail,
  });

  try {
    const {auth, headers} = await authComponent.getAuth(createAuth, ctx);

    await auth.api.changeEmail({
      body: {
        newEmail: normalizedNewEmail,
        callbackURL: args.callbackURL,
      },
      headers,
    });

    await insertAdminAuditLog(
      {db: ctx.db, meta: ctx.meta},
      {
        adminId: userId,
        action: 'account.email_change.verification_queued',
        source: 'account_settings',
      },
    );
    return {success: true};
  } catch (err: unknown) {
    await ctx.db.patch('users', userId, {
      pendingEmail: undefined,
    });
    return await fail(mapEmailChangeError(err));
  }
}
