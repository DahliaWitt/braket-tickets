import {formatDate} from '@angular/common';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';

/** When an announcement went out, and to how many people if that is known. */
export function announcementSentText(
  sentAt: number,
  recipientCount?: number,
): string {
  const sent = `Sent ${formatDate(sentAt, ADMIN_DATETIME, 'en-US')}`;
  if (recipientCount === undefined) return sent;
  return `${sent} to ${recipientCount} recipient${recipientCount === 1 ? '' : 's'}`;
}
