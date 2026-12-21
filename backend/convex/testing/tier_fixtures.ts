import type {TicketTierInput} from '@shared/domain/ticket-tier';

/**
 * A tier list with one fixed-price tier, for tests that call the production
 * event mutations and only need "an event that costs this much".
 */
export function fixedPriceTiers(priceCents: number): TicketTierInput[] {
  return [{name: 'Regular', pricing: {kind: 'fixed', priceCents}}];
}
