import {Injectable, computed, inject} from '@angular/core';
import {injectConvex} from 'convex-angular';

import {AuthService} from '@/core/services/auth.service';
import {injectScopedQuery} from '@/core/utils/scoped-query';
import {api} from '@convex/_generated/api';
import {type Ticket} from '../models/ticket.model';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';
import {logger} from '@/utils/logger';
import {toEventId} from '@/utils/convex-id';
import {extractPaymentErrorMessage} from './payment-error-messages';
import {GuestSessionTokenStoreService} from './guest-session-token-store.service';

type BeginCheckout = FunctionArgs<typeof api.orders.core.beginCheckout>;
type CheckoutResult = FunctionReturnType<typeof api.orders.core.beginCheckout>;
export type CheckoutStatusResponse = FunctionReturnType<
  typeof api.orders.core.syncCheckoutSession
>;

export type LatestPaidOrder = NonNullable<
  NonNullable<
    FunctionReturnType<typeof api.events.public.getAvailability>
  >['latestPaidOrder']
>;

type TicketQueryResult = FunctionReturnType<
  typeof api.tickets.public.getMyTickets
>[number];
type CheckoutTheme = BeginCheckout['checkoutTheme'];
type CheckoutTierId = BeginCheckout['purchase']['tier'];

@Injectable({
  providedIn: 'root',
})
export class PaymentService {
  private convex = injectConvex();
  private auth = inject(AuthService);
  private guestSessionTokens = inject(GuestSessionTokenStoreService);

  private readonly authScope = computed(() => {
    if (!this.auth.isAuthenticated()) {
      return null;
    }

    const user = this.auth.currentUser();
    return user ? user._id : 'authenticated';
  });

  private readonly ticketsQuery = injectScopedQuery(
    api.tickets.public.getMyTickets,
    this.authScope,
    () => ({}),
  );

  triggerRefresh(): void {
    this.ticketsQuery.triggerRefresh();
  }

  private mapTickets(ticketsData: unknown): Ticket[] {
    if (!Array.isArray(ticketsData)) {
      return [];
    }

    return ticketsData
      .map((ticketData) => {
        if (!ticketData || typeof ticketData !== 'object') {
          return null;
        }

        const t = ticketData as TicketQueryResult;
        const {event, ...ticketFields} = t;

        const ticket: Ticket = {...ticketFields};

        if (event) {
          ticket.resolvedEvent = event;
        }

        return ticket;
      })
      .filter((ticket): ticket is Ticket => ticket !== null);
  }

  readonly ticketsResource = {
    value: computed(() => this.mapTickets(this.ticketsQuery.data())),
    isLoading: this.ticketsQuery.isLoading,
    error: this.ticketsQuery.error,
  };

  async getMyTickets(): Promise<Ticket[]> {
    const ticketsData = await this.convex.query(
      api.tickets.public.getMyTickets,
      {},
    );
    return this.mapTickets(ticketsData);
  }

  async getMyTicketPdf(ticketId: Id<'tickets'>): Promise<string> {
    return this.convex.action(api.tickets.actions.getMyTicketPdf, {ticketId});
  }

  async refundTicket(ticketId: string): Promise<boolean> {
    const result = await this.convex.action(api.payments.refunds.refundTicket, {
      ticketId: ticketId as Id<'tickets'>,
    });
    return result.success;
  }

  async claimFreeTicket(
    eventId: string,
    quantity: number,
    tier: CheckoutTierId,
  ): Promise<{success: boolean}> {
    const convexEventId = toEventId(eventId);
    // Fresh key per claim attempt. The Convex client reuses these identical
    // args across its automatic mutation retries, so a network retry replays
    // the same completed order while a deliberate new claim mints a new key
    // and issues a fresh ticket.
    const idempotencyKey = crypto.randomUUID();
    logger.info('[claimFreeTicket] Claiming free ticket', {
      eventId,
      quantity,
      tier,
    });
    try {
      const result = await this.convex.mutation(
        api.orders.core.claimFreeTicket,
        {
          eventId: convexEventId,
          quantity,
          tier,
          idempotencyKey,
        },
      );
      logger.info('[claimFreeTicket] Claimed', {success: result.success});
      return result;
    } catch (error: unknown) {
      logger.error('[claimFreeTicket] Failed', error);
      throw new Error(extractPaymentErrorMessage(error), {cause: error});
    }
  }

  async claimFreeTicketAsGuest(
    eventId: string,
    quantity: number,
    tier: CheckoutTierId,
    sessionToken: string,
    termsAccepted: boolean,
  ): Promise<{success: boolean}> {
    const convexEventId = toEventId(eventId);
    // Fresh key per claim attempt; reused verbatim across the Convex client's
    // automatic mutation retries so a network retry replays the same order.
    const idempotencyKey = crypto.randomUUID();
    logger.info('[claimFreeTicketAsGuest] Claiming', {eventId, quantity, tier});
    try {
      const result = await this.convex.mutation(
        api.orders.core.claimFreeTicketAsGuest,
        {
          eventId: convexEventId,
          quantity,
          tier,
          sessionToken,
          termsAccepted,
          idempotencyKey,
        },
      );
      logger.info('[claimFreeTicketAsGuest] Claimed', {
        success: result.success,
      });
      return result;
    } catch (error: unknown) {
      logger.error('[claimFreeTicketAsGuest] Failed', error);
      throw new Error(extractPaymentErrorMessage(error), {cause: error});
    }
  }

  async startPrimaryCheckoutSession(
    eventId: string,
    quantity: number,
    tier: CheckoutTierId,
    totalAmount: number,
    checkoutTheme: CheckoutTheme,
    acknowledgedPaidOrderId?: Id<'ticket_orders'>,
  ): Promise<CheckoutResult> {
    return this.beginCheckout({
      checkoutTheme,
      purchase: {
        kind: 'primary',
        eventId: toEventId(eventId),
        quantity,
        tier,
        totalAmount,
        acknowledgedPaidOrderId,
      },
    });
  }

  async startGuestCheckoutSession(
    eventId: string,
    quantity: number,
    tier: CheckoutTierId,
    totalAmount: number,
    sessionToken: string,
    checkoutTheme: CheckoutTheme,
    termsAccepted: boolean,
    acknowledgedPaidOrderId?: Id<'ticket_orders'>,
  ): Promise<CheckoutResult> {
    return this.beginCheckout({
      checkoutTheme,
      purchase: {
        kind: 'guest',
        eventId: toEventId(eventId),
        quantity,
        sessionToken,
        termsAccepted,
        tier,
        totalAmount,
        acknowledgedPaidOrderId,
      },
    });
  }

  async startResaleCheckoutSession(
    eventId: string,
    tier: CheckoutTierId,
    totalAmount: number,
    checkoutTheme: CheckoutTheme,
    acknowledgedPaidOrderId?: Id<'ticket_orders'>,
  ): Promise<CheckoutResult> {
    return this.beginCheckout({
      checkoutTheme,
      purchase: {
        kind: 'resale',
        eventId: toEventId(eventId),
        tier,
        totalAmount,
        acknowledgedPaidOrderId,
      },
    });
  }

  private async beginCheckout(args: BeginCheckout): Promise<CheckoutResult> {
    try {
      return await this.convex.action(api.orders.core.beginCheckout, args);
    } catch (error: unknown) {
      logger.error('[beginCheckout] Failed', error);
      throw new Error(extractPaymentErrorMessage(error), {cause: error});
    }
  }

  async syncCheckoutSession(
    checkoutSessionId: string,
    sessionToken?: string,
  ): Promise<CheckoutStatusResponse> {
    logger.info('[syncCheckoutSession] Syncing session', {checkoutSessionId});

    try {
      const status = await this.convex.action(
        api.orders.core.syncCheckoutSession,
        {
          checkoutSessionId,
          sessionToken,
        },
      );

      logger.info('[syncCheckoutSession] Session synced', {
        orderId: status.orderId,
        state: status.state,
      });

      return status;
    } catch (error: unknown) {
      logger.error('[syncCheckoutSession] Failed', error);
      throw new Error(extractPaymentErrorMessage(error), {cause: error});
    }
  }

  async getCheckoutStatus(
    orderId: string,
    sessionToken?: string,
  ): Promise<CheckoutStatusResponse> {
    logger.info('[getCheckoutStatus] Fetching order status', {orderId});

    try {
      return await this.convex.query(api.orders.core.getCheckoutStatus, {
        orderId: orderId as Id<'ticket_orders'>,
        sessionToken,
      });
    } catch (error: unknown) {
      logger.error('[getCheckoutStatus] Failed', error);
      throw new Error(extractPaymentErrorMessage(error), {cause: error});
    }
  }

  async initiateGuestSession(
    email: string,
    magicLinkToken?: string,
    eventId?: Id<'events'>,
  ): Promise<{sessionToken: string}> {
    logger.info('[initiateGuestSession] Starting', {email});
    const existingSessionToken = this.guestSessionTokens.get(email);
    const result = await this.convex.action(
      api.guest_sessions.actions.initiateGuestSession,
      {
        email,
        ...(eventId ? {eventId} : {}),
        ...(existingSessionToken ? {existingSessionToken} : {}),
        ...(magicLinkToken ? {magicLinkToken} : {}),
      },
    );
    this.guestSessionTokens.set(email, result.sessionToken);
    return result;
  }

  rememberGuestSessionToken(email: string, sessionToken: string): void {
    this.guestSessionTokens.set(email, sessionToken);
  }
}
