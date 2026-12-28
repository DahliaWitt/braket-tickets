import {v} from 'convex/values';
import {pick} from 'convex-helpers';
import {literals, systemFields} from 'convex-helpers/validators';
import {communityPublicationStatusValidator} from '../../lib/validators/communities';
import {onboardingStatusValidator} from '../../lib/validators/stripe_connect';

export const VETTING_QUESTION_TYPES = [
  'text',
  'long_text',
  'boolean',
  'select',
  'checkbox',
] as const;
export type VettingQuestionType = (typeof VETTING_QUESTION_TYPES)[number];

export const vettingQuestionTypeValidator = literals(...VETTING_QUESTION_TYPES);

export const vettingQuestionFields = {
  id: v.string(),
  question: v.string(),
  type: vettingQuestionTypeValidator,
  required: v.boolean(),
  options: v.optional(v.array(v.string())),
};

export const vettingQuestionValidator = v.object(vettingQuestionFields);

/** `organizers` table columns; schema.ts builds the table from these. */
export const organizerFields = {
  name: v.string(),
  email: v.optional(v.string()),
  contactInfo: v.optional(v.string()), // Additional contact information
  /**
   * Schema for vetting questions asked during application process.
   */
  vettingQuestions: v.optional(v.array(vettingQuestionValidator)),
  /** Stripe Connect account ID for receiving payouts. */
  stripeConnectedAccountId: v.optional(v.string()),
  /**
   * V2 onboarding lifecycle — replaces the legacy boolean.
   * See {@link onboardingStatusValidator} for state semantics.
   */
  stripeOnboardingStatus: v.optional(onboardingStatusValidator),
  /**
   * Cached from Stripe: whether the connected account can currently accept
   * card charges. Updated by the Accounts V2 event destination handlers and
   * read by checkout to gate third-party organizer sales.
   */
  stripeChargesEnabled: v.optional(v.boolean()),
  /**
   * Cached from Stripe: whether the connected account can currently receive
   * payouts. Sourced from Stripe Balance Settings
   * (`balance_settings.payments.payouts.status`). Gates the payout cron and
   * exposes account health in the UI.
   */
  stripePayoutsEnabled: v.optional(v.boolean()),
  /**
   * `requirements.entries[].description` values from Stripe where
   * `awaiting_action_from === 'user'`, cached from the most recent status
   * refresh so promoter dashboards can render them without a round trip.
   */
  stripeCurrentlyDue: v.optional(v.array(v.string())),
  /** Stripe may be holding back $200, to release after the last resale event. */
  stripeHoldsResaleMinimum: v.optional(v.boolean()),
  /** Whether this organizer is the platform itself (Braket). Platform organizer events use direct Stripe charges — no Connect payout, no application fee. */
  isPlatformOrganizer: v.optional(v.boolean()),
  /** Short description/blurb for the community directory. */
  description: v.optional(v.string()),
  /** Community website URL. */
  website: v.optional(v.string()),
  /** Convex storage ID for the community logo/image. Null clears the logo. */
  logoStorageId: v.optional(v.nullable(v.id('_storage'))),
  /** Whether the community appears in the public directory on the homepage. */
  isPublicDirectory: v.boolean(),
  /** URL-friendly identifier. Auto-generated from name, manually overridable. */
  slug: v.optional(v.string()),
  /**
   * Application lifecycle status for this community.
   * - draft: Community profile can exist but applications are closed.
   * - published: Applications are open (requires at least one vetting question).
   */
  status: communityPublicationStatusValidator,
  codeOfConduct: v.optional(v.string()),
};

/**
 * Community fields any permitted viewer may read. Lists each field on purpose:
 * a new column stays private until it is added here.
 */
const communityViewerFields = pick(organizerFields, [
  'name',
  'email',
  'contactInfo',
  'vettingQuestions',
  'isPlatformOrganizer',
  'description',
  'website',
  'logoStorageId',
  'isPublicDirectory',
  'slug',
  'status',
  'codeOfConduct',
]);

/** Stripe fields only community admins may read. */
const communityAdminStripeFields = pick(organizerFields, [
  'stripeConnectedAccountId',
  'stripeOnboardingStatus',
  'stripeChargesEnabled',
  'stripePayoutsEnabled',
  'stripeCurrentlyDue',
  'stripeHoldsResaleMinimum',
]);

export const communityViewerDocValidator = v.object({
  ...systemFields('organizers'),
  ...communityViewerFields,
  logoUrl: v.optional(v.string()),
});

/** Raw `organizers` document, for internal functions that return it unstripped. */
export const organizerDocValidator = v.object({
  ...systemFields('organizers'),
  ...organizerFields,
});

export const communityAdminDocValidator = v.object({
  ...systemFields('organizers'),
  ...communityViewerFields,
  ...communityAdminStripeFields,
  logoUrl: v.optional(v.string()),
  organizerPaymentReady: v.optional(v.boolean()),
  organizerPayoutReady: v.optional(v.boolean()),
});
