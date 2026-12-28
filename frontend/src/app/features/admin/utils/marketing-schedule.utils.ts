import {dateKeyToLocalDate} from '@shared/event-time';

export interface MarketingScheduleState {
  date: Date;
  time: string;
}

export function formatLocalDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatLocalTimeInput(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function parseLocalDateInput(value: string): Date | null {
  return dateKeyToLocalDate(value);
}

export function getScheduleStateForTimestamp(
  timestamp: number,
): MarketingScheduleState {
  const scheduleDate = new Date(timestamp);
  return {
    date: new Date(
      scheduleDate.getFullYear(),
      scheduleDate.getMonth(),
      scheduleDate.getDate(),
    ),
    time: formatLocalTimeInput(scheduleDate),
  };
}

export function getDefaultScheduleState(): MarketingScheduleState {
  const nextSlot = new Date(Date.now() + 15 * 60_000);
  nextSlot.setSeconds(0, 0);
  nextSlot.setMinutes(Math.ceil(nextSlot.getMinutes() / 5) * 5);
  return getScheduleStateForTimestamp(nextSlot.getTime());
}

export function buildLocalScheduledForMs(
  date: Date | null,
  time: string,
): number | null {
  if (!date || !time) return null;

  const [hoursRaw, minutesRaw] = time.split(':');
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }

  const scheduledFor = new Date(date);
  scheduledFor.setHours(hours, minutes, 0, 0);
  return scheduledFor.getTime();
}
