import type {Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import type {AssertEqual} from '../type_utils';

export const audienceScopeValidator = literals(
  'community',
  'community_and_trusted',
);
export type AudienceScope = 'community' | 'community_and_trusted';

const _audienceScopeValidatorMatchesType: AssertEqual<
  Infer<typeof audienceScopeValidator>,
  AudienceScope
> = true;

export const MARKETING_EMAIL_STATUSES = [
  'scheduled',
  'sending',
  'sent',
  'partial',
  'cancelled',
] as const;
export type MarketingEmailStatus = (typeof MARKETING_EMAIL_STATUSES)[number];

export const marketingEmailStatusValidator = literals(
  ...MARKETING_EMAIL_STATUSES,
);

const _marketingEmailStatusValidatorMatchesType: AssertEqual<
  Infer<typeof marketingEmailStatusValidator>,
  MarketingEmailStatus
> = true;
