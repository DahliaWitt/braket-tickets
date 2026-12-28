import {
  customAction,
  customMutation,
  customQuery,
} from 'convex-helpers/server/customFunctions';
import {v} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {action, mutation, query} from '../_generated/server';
import {isTestEnvironment, isUnitTestRuntime} from '../lib/environment';

// Wrappers to use for functions that should only be called from tests.
// These check IS_TEST or the process-local VITEST flag.
// isUnitTestRuntime() is safe because VITEST is set by the vitest runner
// and cannot be configured via Convex deployment environment variables.
// This allows sandbox contract tests to set IS_TEST=false (disabling mocked
// Stripe calls in stripe/actions) while still using testing/ helpers for setup.
export const testingQuery = customQuery(query, {
  args: {},
  input: async () => {
    if (!isTestEnvironment() && !isUnitTestRuntime()) {
      throw new Error(
        'Calling a test only function in an unexpected environment',
      );
    }
    return {ctx: {}, args: {}};
  },
});

export const testingMutation = customMutation(mutation, {
  args: {},
  input: async () => {
    if (!isTestEnvironment() && !isUnitTestRuntime()) {
      throw new Error(
        'Calling a test only function in an unexpected environment',
      );
    }
    return {ctx: {}, args: {}};
  },
});

export const testingAction = customAction(action, {
  args: {},
  input: async () => {
    if (!isTestEnvironment() && !isUnitTestRuntime()) {
      throw new Error(
        'Calling a test only function in an unexpected environment',
      );
    }
    return {ctx: {}, args: {}};
  },
});

export const seedOrderStatusValidator = literals(
  'pending',
  'completed',
  'refunded',
);

export const seedUserViaSignUpResultValidator = v.object({
  userId: v.id('users'),
  email: v.string(),
});

export const seedDemoDataValidator = v.object({
  communities: v.object({
    lot45Id: v.id('organizers'),
    sisterCityId: v.id('organizers'),
    midnightSoundId: v.id('organizers'),
    deepEndId: v.id('organizers'),
  }),
  events: v.object({
    concreteWaxId: v.id('events'),
    lowFrequencyId: v.id('events'),
    backyardSessionsId: v.id('events'),
    nightMarketId: v.id('events'),
    springFundraiserId: v.id('events'),
    rooftopListeningId: v.id('events'),
  }),
});
