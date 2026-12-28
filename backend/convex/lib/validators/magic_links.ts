import type {Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import type {AssertEqual} from '../type_utils';

export const MAGIC_LINK_STATUSES = ['active', 'paused', 'disabled'] as const;
export type MagicLinkStatus = (typeof MAGIC_LINK_STATUSES)[number];

export const magicLinkStatusValidator = literals(...MAGIC_LINK_STATUSES);

const _magicLinkStatusValidatorMatchesType: AssertEqual<
  Infer<typeof magicLinkStatusValidator>,
  MagicLinkStatus
> = true;

export const MAGIC_LINK_VALIDATION_ERRORS = [
  'invalid',
  'paused',
  'disabled',
  'expired',
  'maxed',
] as const;
export type MagicLinkValidationError =
  (typeof MAGIC_LINK_VALIDATION_ERRORS)[number];

export const magicLinkValidationErrorValidator = literals(
  ...MAGIC_LINK_VALIDATION_ERRORS,
);

const _magicLinkValidationErrorValidatorMatchesType: AssertEqual<
  Infer<typeof magicLinkValidationErrorValidator>,
  MagicLinkValidationError
> = true;
