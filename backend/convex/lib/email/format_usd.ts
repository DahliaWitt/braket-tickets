/**
 * Formats integer cents as a dollar string for email copy ("$23.95").
 *
 * `@shared/pricing/pricing-summary`'s `formatUsdCents` relies on
 * `trailingZeroDisplay`, which the backend's ES2022 lib types do not know, so
 * backend email code formats here instead.
 */
export function formatEmailUsdCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
