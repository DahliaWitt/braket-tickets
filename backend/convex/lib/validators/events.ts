import {v, type Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {
  EVENT_STATUSES,
  type EventStatus as SharedEventStatus,
} from '@shared/domain/event-status';
import {
  EVENT_VISIBILITIES,
  type EventVisibility as SharedEventVisibility,
} from '@shared/domain/event-visibility';
import {
  TICKET_SALES_STATUSES,
  type TicketSalesStatus as SharedTicketSalesStatus,
} from '@shared/domain/ticket-sales-status';
import type {AssertEqual} from '../type_utils';

export type EventVisibility = SharedEventVisibility;
export type {EventStatus} from '@shared/domain/event-status';
export type TicketSalesStatus = SharedTicketSalesStatus;

export const eventVisibilityValueValidator = literals(...EVENT_VISIBILITIES);

export const eventVisibilityValidator = v.optional(
  eventVisibilityValueValidator,
);

export const eventStatusValidator = literals(...EVENT_STATUSES);

const _eventStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof eventStatusValidator>,
  SharedEventStatus
> = true;

const _eventVisibilityValidatorMatchesShared: AssertEqual<
  Infer<typeof eventVisibilityValueValidator>,
  SharedEventVisibility
> = true;

export const ticketSalesStatusValueValidator = literals(
  ...TICKET_SALES_STATUSES,
);

export const ticketSalesStatusValidator = v.optional(
  ticketSalesStatusValueValidator,
);

const _ticketSalesStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof ticketSalesStatusValueValidator>,
  SharedTicketSalesStatus
> = true;
