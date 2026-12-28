import type {Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {GUEST_TYPES, type GuestType} from '@shared/domain/guest-type';
import type {AssertEqual} from '../type_utils';

export type {GuestType};

export const guestTypeValidator = literals(...GUEST_TYPES);

const _guestTypeValidatorMatchesType: AssertEqual<
  Infer<typeof guestTypeValidator>,
  GuestType
> = true;
