import {ConvexError} from 'convex/values';
import {normalizeRuntimeErrorMessage} from '@/core/utils/error-message.utils';
import {
  isPaymentErrorCode,
  type PaymentErrorCode,
} from '@shared/contracts/payment-error-codes';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = entry;
  }
  return out;
}

const PAYMENT_ERROR_MESSAGES = {
  SESSION_EXPIRED: 'Session expired, please try again',
  SESSION_RESUME_REQUIRED:
    'We found an existing guest checkout for this email. Check your email for a resume link.',
  SOLD_OUT: 'This event is sold out',
  TICKET_LIMIT_EXCEEDED:
    'This order would put you over the ticket limit for this event. Check your tickets or choose fewer.',
  TIER_SOLD_OUT:
    'There are not enough tickets left in that tier. Choose fewer tickets or another tier.',
  TIER_NOT_ON_SALE: 'That tier is no longer on sale. Choose another tier.',
  TIER_VETTED_ONLY:
    'That tier is for vetted community members only. Choose another tier.',
  RESALE_VETTED_ONLY:
    'Resale tickets for this event are for vetted community members only.',
  ORDER_NOT_OPEN: 'This reservation is no longer open',
  EXISTING_PAID_ORDER:
    'You already purchased tickets for this event. Refresh to view your tickets before buying more.',
  ORDER_PAYMENT_CONFIRMING:
    'Your payment is being confirmed. Refresh to check your tickets before paying again.',
  RESERVATION_EXPIRED: 'This reservation has expired. Please try again.',
  EVENT_UNAVAILABLE: 'This event is no longer available for checkout',
  LISTING_UNAVAILABLE: 'This resale listing is no longer available',
  INVALID_STATE: 'This checkout could not be completed',
  PRICE_MISMATCH: 'Price has changed, please refresh',
  ORDER_TOTAL_TOO_HIGH:
    'That order is too large for one payment. Choose fewer tickets or a lower amount.',
  RATE_LIMITED: 'Too many attempts, try again later',
  ORGANIZER_STRIPE_NOT_CONNECTED:
    'Tickets aren\u2019t available right now. The organizer needs to finish setting up payments. Contact them if you have questions.',
  ORGANIZER_STRIPE_CHARGES_DISABLED:
    'Tickets aren\u2019t available right now. The organizer needs to finish setting up payments. Contact them if you have questions.',
  ORGANIZER_STRIPE_ONBOARDING_INCOMPLETE:
    'Tickets aren\u2019t available right now. The organizer needs to finish setting up payments. Contact them if you have questions.',
  ORDER_CONNECTED_ACCOUNT_MISMATCH:
    'Checkout configuration changed. Please close the checkout and try again.',
  TERMS_NOT_ACCEPTED: 'Please accept the terms of service to continue',
  HELD_IN_OTHER_CHECKOUT:
    'Tickets for this email are already on hold in another checkout. Finish that checkout on the device where you started it (or from a resume link, if we emailed you one), or try again in 30 minutes when the hold expires.',
} satisfies Record<PaymentErrorCode, string>;

const GENERIC_PAYMENT_FALLBACK =
  'Payment processing failed. Please try again or contact support if the problem persists.';

export function extractPaymentErrorMessage(
  err: unknown,
  fallback: string = GENERIC_PAYMENT_FALLBACK,
): string {
  let message = '';

  if (err instanceof ConvexError) {
    const data: unknown = err.data;
    if (typeof data === 'string') {
      message = data;
    } else {
      const obj = asRecord(data);
      if (obj) {
        // The @convex-dev/rate-limiter component throws ConvexError with
        // {kind: 'RateLimited', name, retryAfter} and no `code` field, so it
        // would otherwise fall through every branch below to the generic
        // fallback. Surface the wait time when we have it.
        if (obj['kind'] === 'RateLimited') {
          const retryAfter = obj['retryAfter'];
          if (typeof retryAfter === 'number' && retryAfter > 0) {
            const minutes = Math.max(1, Math.ceil(retryAfter / 60_000));
            return `Too many attempts, try again in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
          }
          return PAYMENT_ERROR_MESSAGES.RATE_LIMITED;
        }

        const code = typeof obj['code'] === 'string' ? obj['code'] : null;
        const rawMessage =
          typeof obj['message'] === 'string' ? obj['message'] : '';

        // Prefer the buyer-facing copy for known payment codes. The backend
        // always sends both `code` and `message` (see appErrorData in
        // backend/convex/lib/errors.ts), and the raw message can leak internal
        // diagnostics (e.g. PRICE_MISMATCH carries raw cent amounts), so a
        // known code must win over the message. Fall back to the message for
        // unknown/absent codes, and to the code itself only as a last resort.
        if (code !== null && isPaymentErrorCode(code)) {
          message = PAYMENT_ERROR_MESSAGES[code];
        } else if (rawMessage !== '') {
          message = rawMessage;
        } else if (code !== null) {
          message = code;
        }
      }
    }
  } else if (err instanceof Error) {
    message = err.message;
  } else {
    message = String(err);
  }

  message = normalizeRuntimeErrorMessage(message);

  if (
    !message ||
    message === 'CONVEX_ERROR' ||
    message === 'Error' ||
    // Unhandled prod errors keep their Request ID after normalization.
    /^(?:\[Request ID:[^\]]*\]\s*)?Server Error$/.test(message)
  ) {
    return fallback;
  }

  return message;
}

function extractConvexErrorRecord(
  err: unknown,
): Record<string, unknown> | null {
  const candidate =
    err instanceof ConvexError
      ? err
      : err instanceof Error && err.cause instanceof ConvexError
        ? err.cause
        : null;
  if (!candidate) return null;
  return asRecord(candidate.data);
}

export function isRateLimitedError(err: unknown): boolean {
  const data = extractConvexErrorRecord(err);
  if (!data) return false;
  return data['kind'] === 'RateLimited' || data['code'] === 'RATE_LIMITED';
}

export function isCheckoutAuthError(err: unknown): boolean {
  const data = extractConvexErrorRecord(err);
  if (!data) return false;
  return (
    data['code'] === 'UNAUTHENTICATED' ||
    data['code'] === 'FORBIDDEN' ||
    data['code'] === 'RESERVATION_EXPIRED'
  );
}

export function extractOrderPaymentConfirming(
  err: unknown,
): {orderId: string; stripeCheckoutSessionId: string} | null {
  const data = extractConvexErrorRecord(err);
  if (data?.['code'] !== 'ORDER_PAYMENT_CONFIRMING') return null;
  const orderId = data['orderId'];
  const stripeCheckoutSessionId = data['stripeCheckoutSessionId'];
  if (
    typeof orderId !== 'string' ||
    typeof stripeCheckoutSessionId !== 'string'
  ) {
    return null;
  }
  return {orderId, stripeCheckoutSessionId};
}

export function extractExistingPaidOrder(
  err: unknown,
): {orderId: string; quantity: number; completedAt: number} | null {
  const data = extractConvexErrorRecord(err);
  if (data?.['code'] !== 'EXISTING_PAID_ORDER') return null;
  const orderId = data['orderId'];
  const quantity = data['quantity'];
  const completedAt = data['completedAt'];
  if (
    typeof orderId !== 'string' ||
    typeof quantity !== 'number' ||
    typeof completedAt !== 'number'
  ) {
    return null;
  }
  return {orderId, quantity, completedAt};
}
