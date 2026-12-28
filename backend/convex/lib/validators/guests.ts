import type {Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import type {AssertEqual} from '../type_utils';

export const GUEST_TYPES = ['guest', 'artist guest', 'staff'] as const;
export type GuestType = (typeof GUEST_TYPES)[number];

export const guestTypeValidator = literals(...GUEST_TYPES);

const _guestTypeValidatorMatchesType: AssertEqual<
  Infer<typeof guestTypeValidator>,
  GuestType
> = true;
