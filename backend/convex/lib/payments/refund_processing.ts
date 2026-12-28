import type {Id} from '../../_generated/dataModel';
import type {ActionCtx} from '../../_generated/server';
import {internal} from '../../_generated/api';
import {throwUnauthenticated, throwUnauthorized} from '../../lib/errors';

/**
 * Require the authenticated caller to have refund access for the given
 * order. Refund access is granted to community admins of the organizer
 * that owns the order's event (via `_isCommunityAdminOrRoot`, which
 * also passes for platform root admins). Returns the resolved user id
 * so the caller can attribute the refund in audit logs.
 *
 * Throws UNAUTHENTICATED if no session, UNAUTHORIZED if the caller is
 * neither a community admin of the event's organizer nor a root admin,
 * and NOT_FOUND if the order or its event is missing.
 */
export async function requireRefundOrderAction(
  ctx: Pick<ActionCtx, 'runQuery'>,
  orderId: Id<'ticket_orders'>,
): Promise<Id<'users'>> {
  const userId = await ctx.runQuery(
    internal.lib.auth_helpers.getAuthUserIdInternal,
    {},
  );
  if (!userId) throwUnauthenticated();

  const organizerId = await ctx.runQuery(
    internal.payments.refunds._getOrderOrganizer,
    {orderId},
  );
  if (!organizerId) throwUnauthorized();

  const hasAccess = await ctx.runQuery(
    internal.lib.access._isCommunityAdminOrRoot,
    {userId, organizerId},
  );
  if (!hasAccess) throwUnauthorized();

  return userId;
}

/**
 * Same as `requireRefundOrderAction` but for a single-ticket refund,
 * where the caller has a ticket id instead of an order id. Resolves the
 * ticket's order, then defers to the order-level helper.
 */
export async function requireRefundTicketAction(
  ctx: Pick<ActionCtx, 'runQuery'>,
  ticketId: Id<'tickets'>,
): Promise<Id<'users'>> {
  const orderId = await ctx.runQuery(
    internal.payments.refunds._getTicketOrderId,
    {ticketId},
  );
  if (!orderId) throwUnauthorized();
  return requireRefundOrderAction(ctx, orderId);
}
