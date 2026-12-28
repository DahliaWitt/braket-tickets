import {getConvexErrorData} from '@/core/utils/error-message.utils';

// LINT.IfChange
/** Must match MANAGEMENT_DATA_TOO_LARGE_CODE in backend/convex/lib/management_limits.ts */
export const MANAGEMENT_DATA_TOO_LARGE_CODE = 'MANAGEMENT_DATA_TOO_LARGE';
// LINT.ThenChange("../../../../../../backend/convex/lib/management_limits.ts")

export function getManagementDataTooLargeMessage(
  error: unknown,
): string | null {
  const data = getConvexErrorData(error);
  if (!data || data['code'] !== MANAGEMENT_DATA_TOO_LARGE_CODE) {
    return null;
  }

  return typeof data['message'] === 'string' ? data['message'] : null;
}

const MANAGEMENT_ACCESS_DENIED_MESSAGE =
  "you don't have access to manage this event";

/**
 * Copy for a FORBIDDEN refusal from a management read. The generic load error
 * says "refresh to try again", which cannot help when the account lacks access.
 */
export function getManagementAccessDeniedMessage(
  error: unknown,
): string | null {
  const data = getConvexErrorData(error);
  return data?.['code'] === 'FORBIDDEN'
    ? MANAGEMENT_ACCESS_DENIED_MESSAGE
    : null;
}
