import type {Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import type {AssertEqual} from '../type_utils';

export const ADMIN_INVITE_STATUSES = [
  'pending',
  'redeemed',
  'cancelled',
] as const;
export type AdminInviteStatus = (typeof ADMIN_INVITE_STATUSES)[number];

export const adminInviteStatusValidator = literals(...ADMIN_INVITE_STATUSES);

const _adminInviteStatusValidatorMatchesType: AssertEqual<
  Infer<typeof adminInviteStatusValidator>,
  AdminInviteStatus
> = true;
