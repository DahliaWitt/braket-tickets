import {
  maxLength,
  required,
  validate,
  type SchemaFn,
} from '@angular/forms/signals';
import {
  MAX_EVENT_DURATION_DAYS,
  MAX_EVENT_DURATION_MS,
  MAX_EVENT_TITLE_LENGTH,
} from '@shared/constants';
import {
  combineLocalEventDateTime,
  isDateDirty,
  isLocalEventDateTimeValid,
} from '@/features/admin/utils/event-date.utils';
import {notBlank} from '@/utils/signal-form';
import {type EventFormModel} from './event-editor.form-model';

export interface EventFormSchemaDeps {
  /** Earliest date a new or moved event may start on. */
  minimumEventDate: () => Date;
  isCreateMode: () => boolean;
  /** Start date as loaded, so an untouched past date still saves in edit mode. */
  pristineDate: () => Date | null;
}

/** Validation rules of the event editor's Signal Form. */
export function eventFormSchema(
  deps: EventFormSchemaDeps,
): SchemaFn<EventFormModel> {
  return (f) => {
    required(f.title);
    notBlank(f.title);
    maxLength(f.title, MAX_EVENT_TITLE_LENGTH, {
      message: `Title cannot exceed ${MAX_EVENT_TITLE_LENGTH} characters`,
    });

    required(f.date);
    required(f.time);
    validate(f.time, (ctx) => {
      const date = ctx.valueOf(f.date);
      const time = ctx.value();
      if (!date || !time) return null;

      return isLocalEventDateTimeValid(date, time)
        ? null
        : {
            kind: 'invalidEventTime',
            message: 'Choose a valid time for this date',
          };
    });
    validate(f.date, ({value}) => {
      const date = value();
      if (!date) return null;

      const isPast = date.getTime() < deps.minimumEventDate().getTime();
      if (!isPast) return null;

      const pastDate = {
        kind: 'pastDate',
        message: 'Date cannot be in the past',
      };
      if (deps.isCreateMode()) return pastDate;
      return isDateDirty(date, deps.pristineDate()) ? pastDate : null;
    });

    validate(f.endTime, (ctx) => {
      const endDate = ctx.valueOf(f.endDate);
      const endTime = ctx.value();
      if (!endDate && !endTime) return null;
      if (!endDate || !endTime) {
        return {
          kind: 'endDateTimePair',
          message: 'Set both end date and time, or clear both',
        };
      }
      if (!isLocalEventDateTimeValid(endDate, endTime)) {
        return {
          kind: 'invalidEventTime',
          message: 'Choose a valid time for this date',
        };
      }

      const startDate = ctx.valueOf(f.date);
      const startTime = ctx.valueOf(f.time);
      if (
        !startDate ||
        !startTime ||
        !isLocalEventDateTimeValid(startDate, startTime)
      ) {
        return null;
      }

      const start = combineLocalEventDateTime(startDate, startTime);
      const end = combineLocalEventDateTime(endDate, endTime);
      if (end.getTime() <= start.getTime()) {
        return {
          kind: 'endBeforeStart',
          message: 'End date must be after the event start',
        };
      }
      // Mirror the backend cap (and its wording) so an over-long span is caught
      // before submit.
      if (end.getTime() - start.getTime() > MAX_EVENT_DURATION_MS) {
        return {
          kind: 'endTooFar',
          message: `End date must be within ${MAX_EVENT_DURATION_DAYS} days of the event start`,
        };
      }
      return null;
    });

    validate(f.totalTickets, ({value}) => {
      const tickets = value().trim();
      if (tickets === '') {
        return {kind: 'minTickets', message: 'Must have at least 1 ticket'};
      }

      const num = Number(tickets);
      if (Number.isNaN(num) || !Number.isInteger(num)) {
        return {kind: 'wholeNumber', message: 'Must be a whole number'};
      }

      return num < 1
        ? {kind: 'minTickets', message: 'Must have at least 1 ticket'}
        : null;
    });

    validate(f.maxTicketsPerUser, ({value}) => {
      const maxTicketsPerUser = value().trim();
      if (maxTicketsPerUser === '') return null;

      const num = Number(maxTicketsPerUser);
      return Number.isNaN(num) || !Number.isInteger(num)
        ? {kind: 'wholeNumber', message: 'Must be a whole number'}
        : null;
    });

    validate(f.maxTicketsPerUser, ({value}) => {
      const v = value().trim();
      if (v === '') return null;
      const num = Number(v);
      if (Number.isNaN(num) || !Number.isInteger(num)) return null;
      return num < 1 ? {kind: 'minValue', message: 'Must be at least 1'} : null;
    });

    required(f.organizerId, {when: () => deps.isCreateMode()});
  };
}
