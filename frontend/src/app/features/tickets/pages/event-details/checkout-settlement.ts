import {
  DestroyRef,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import {injectQuery, skipToken} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {AuthService} from '@/core/services/auth.service';
import {injectConvexAuthConfirmed} from '@/core/utils/convex-auth-ready';
import {
  isCheckoutAuthError,
  isRateLimitedError,
} from '../../services/payment-error-messages';
import {PaymentService} from '../../services/payment.service';
import {CheckoutStore} from './checkout-store';

export type CheckoutSyncOutcome =
  'completed' | 'released' | 'open' | 'rate_limited' | 'auth_error' | 'aborted';

/**
 * Delays before each `syncCheckoutSession` call (5 total attempts over 37s),
 * staying inside the 10/min `orderSyncCheckoutSession` rate limit while
 * recovering quickly from transient Convex or Stripe blips.
 */
export const CHECKOUT_SYNC_BACKOFF_DELAYS_MS = [
  0, 2_000, 5_000, 10_000, 20_000,
] as const;

const UNCONFIRMED_RELEASED_MESSAGE =
  'Your reservation could not be confirmed automatically. Check your tickets or email before trying again, or contact support if you were charged.';

const UNCONFIRMED_PENDING_MESSAGE =
  "We're still waiting on confirmation for your payment. Check your tickets or email shortly — please don't pay again.";

interface RunCheckoutSyncBackoffOptions {
  paymentService: Pick<PaymentService, 'syncCheckoutSession'>;
  checkoutSessionId: string;
  sessionToken?: string;
  signal: AbortSignal;
  delaysMs?: readonly number[];
}

function waitWithSignal(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }, ms);
    signal.addEventListener('abort', onAbort, {once: true});
  });
}

/**
 * Serialized, abortable sync retry loop run alongside the reactive
 * `getCheckoutStatus` subscription while post-payment confirmation is checking.
 */
export async function runCheckoutSyncBackoff({
  paymentService,
  checkoutSessionId,
  sessionToken,
  signal,
  delaysMs = CHECKOUT_SYNC_BACKOFF_DELAYS_MS,
}: RunCheckoutSyncBackoffOptions): Promise<CheckoutSyncOutcome> {
  for (const delayMs of delaysMs) {
    const shouldContinue = await waitWithSignal(delayMs, signal);
    if (!shouldContinue) {
      return 'aborted';
    }

    try {
      const status = await paymentService.syncCheckoutSession(
        checkoutSessionId,
        sessionToken,
      );
      if (signal.aborted) {
        return 'aborted';
      }
      if (status.state === 'completed' || status.state === 'released') {
        return status.state;
      }
    } catch (error: unknown) {
      if (signal.aborted) {
        return 'aborted';
      }
      if (isRateLimitedError(error)) {
        return 'rate_limited';
      }
      if (isCheckoutAuthError(error)) {
        return 'auth_error';
      }
    }
  }

  return signal.aborted ? 'aborted' : 'open';
}

interface SettlementEventScope {
  eventId: Signal<Id<'events'>>;
  initializedEventId: Signal<string | null>;
}

/**
 * Component-scoped coordinator for post-payment settlement confirmation.
 * Runs the reactive `getCheckoutStatus` subscription in parallel with
 * serialized `syncCheckoutSession` backoff retries and guards every callback
 * against component destruction, event changes, and newer confirmation runs.
 */
@Injectable()
export class CheckoutSettlementController {
  private readonly destroyRef = inject(DestroyRef);
  private readonly auth = inject(AuthService);
  private readonly convexAuthConfirmed = injectConvexAuthConfirmed();
  private readonly paymentService = inject(PaymentService);
  private readonly checkoutStore = inject(CheckoutStore);
  private readonly scope = signal<SettlementEventScope | null>(null);

  private destroyed = false;
  private generation = 0;
  private abortController: AbortController | null = null;
  private syncInFlight = false;

  constructor() {
    injectQuery(
      api.orders.core.getCheckoutStatus,
      () => {
        const status = this.checkoutStore.paymentStatus();
        const orderId = this.checkoutStore.activeOrderId();
        if (
          (status !== 'checking' && status !== 'unconfirmed') ||
          !orderId ||
          !this.isCurrentEvent()
        ) {
          return skipToken;
        }
        const sessionToken = this.sessionToken();
        if (!sessionToken && !this.convexAuthConfirmed()) {
          return skipToken;
        }
        return {
          orderId: orderId as Id<'ticket_orders'>,
          sessionToken,
        };
      },
      {
        onSuccess: (status) => {
          if (
            !status ||
            this.destroyed ||
            !this.isCurrentEvent() ||
            status.orderId !== this.checkoutStore.activeOrderId()
          ) {
            return;
          }
          if (status.state === 'completed') {
            this.complete();
          } else if (status.state === 'released' && !this.syncInFlight) {
            this.showUnconfirmed(UNCONFIRMED_RELEASED_MESSAGE);
          }
        },
        onError: () => {
          if (this.destroyed || !this.isCurrentEvent() || this.syncInFlight) {
            return;
          }
          if (this.checkoutStore.paymentStatus() === 'checking') {
            this.showUnconfirmed(UNCONFIRMED_PENDING_MESSAGE);
          }
        },
      },
    );

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.cancel();
    });
  }

  bind(scope: SettlementEventScope): void {
    this.scope.set(scope);
  }

  cancel(): void {
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.syncInFlight = false;
  }

  async start(orderId: string, checkoutSessionId: string): Promise<void> {
    this.cancel();
    const generation = this.generation;
    const targetEventId = this.scope()?.eventId() ?? null;
    const sessionToken = this.sessionToken();

    // Enter checking synchronously so the reactive getCheckoutStatus query
    // subscribes immediately alongside the sync retry loop.
    this.checkoutStore.paymentErrorMessage.set(null);
    this.checkoutStore.paymentStatus.set('checking');

    const controller = new AbortController();
    this.abortController = controller;
    this.syncInFlight = true;

    let outcome: CheckoutSyncOutcome;
    try {
      outcome = await runCheckoutSyncBackoff({
        paymentService: this.paymentService,
        checkoutSessionId,
        sessionToken,
        signal: controller.signal,
      });
    } finally {
      if (this.generation === generation) {
        this.syncInFlight = false;
        this.abortController = null;
      }
    }

    if (
      this.destroyed ||
      this.generation !== generation ||
      (this.scope()?.eventId() ?? null) !== targetEventId ||
      this.checkoutStore.activeOrderId() !== orderId
    ) {
      return;
    }

    if (outcome === 'completed') {
      this.complete();
      return;
    }

    if (outcome === 'released') {
      this.showUnconfirmed(UNCONFIRMED_RELEASED_MESSAGE);
      return;
    }

    if (outcome !== 'aborted') {
      this.showUnconfirmed(UNCONFIRMED_PENDING_MESSAGE);
    }
  }

  private isCurrentEvent(): boolean {
    const scope = this.scope();
    return scope !== null && scope.eventId() === scope.initializedEventId();
  }

  private sessionToken(): string | undefined {
    return (
      this.checkoutStore.activeSessionGuestToken() ??
      (this.auth.user()
        ? undefined
        : (this.checkoutStore.guestSessionToken() ?? undefined))
    );
  }

  private complete(): void {
    this.cancel();
    this.paymentService.triggerRefresh();
    this.checkoutStore.paymentErrorMessage.set(null);
    this.checkoutStore.paymentStatus.set('success');
  }

  private showUnconfirmed(message: string): void {
    this.checkoutStore.paymentErrorMessage.set(message);
    this.checkoutStore.paymentStatus.set('unconfirmed');
  }
}
