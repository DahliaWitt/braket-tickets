'use node';

import {v} from 'convex/values';
import {
  hashPassword as betterAuthHashPassword,
  verifyPassword as betterAuthVerifyPassword,
} from 'better-auth/crypto';

import {internalAction} from '../_generated/server';

/**
 * Node-runtime scrypt password hashing and verification for Better Auth.
 *
 * Better Auth's `better-auth/crypto` selects `node:crypto.scrypt` under the
 * Node export condition (libuv thread pool, non-blocking) and falls back to
 * pure-JS `@noble/hashes/scrypt` in the default Convex V8 runtime, where it
 * blocks the V8 isolate and exceeds the one-second mutation budget. Delegating
 * directly to `better-auth/crypto` here keeps parameters and `<salt>:<key>`
 * formatting identical to Better Auth.
 *
 * Never log `password` or `hash` values in this module.
 */
export const hashPassword = internalAction({
  args: {password: v.string()},
  returns: v.string(),
  handler: async (_ctx, args): Promise<string> => {
    return await betterAuthHashPassword(args.password);
  },
});

export const verifyPassword = internalAction({
  args: {
    hash: v.string(),
    password: v.string(),
  },
  returns: v.boolean(),
  handler: async (_ctx, args): Promise<boolean> => {
    return await betterAuthVerifyPassword({
      hash: args.hash,
      password: args.password,
    });
  },
});
