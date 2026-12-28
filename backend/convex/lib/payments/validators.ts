import {v} from 'convex/values';
import {literals} from 'convex-helpers/validators';

/** `pending`: Stripe has the refund, or may have it, but has not paid it yet. */
const refundResultStatusValidator = literals('succeeded', 'pending');

export const refundResultValidator = v.object({
  success: v.boolean(),
  status: refundResultStatusValidator,
  refundedAmount: v.number(),
  ticketsRefunded: v.number(),
  lostProcessingFee: v.number(),
});

export const refundTicketResultValidator = v.object({
  success: v.boolean(),
  status: refundResultStatusValidator,
  refundedAmount: v.number(),
  lostProcessingFee: v.number(),
});
