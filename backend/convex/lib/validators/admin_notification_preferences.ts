import type {Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import type {AssertEqual} from '../type_utils';

export const ADMIN_NOTIFICATION_PREFERENCE_MODES = ['all', 'digest'] as const;
export type AdminNotificationPreferenceMode =
  (typeof ADMIN_NOTIFICATION_PREFERENCE_MODES)[number];

export const adminNotificationPreferenceModeValidator = literals(
  ...ADMIN_NOTIFICATION_PREFERENCE_MODES,
);

const _adminNotificationPreferenceModeValidatorMatchesType: AssertEqual<
  Infer<typeof adminNotificationPreferenceModeValidator>,
  AdminNotificationPreferenceMode
> = true;
