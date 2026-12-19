import {ComponentHarness} from '@angular/cdk/testing';

/** Tier visibility warnings, wherever they are shown. */
export class TicketTierVisibilityWarningsHarness extends ComponentHarness {
  static hostSelector = 'app-ticket-tier-visibility-warnings';

  private readonly items = this.locatorForAll(
    '[data-testid="ticket-tier-visibility-warning"]',
  );

  /** Each warning as `{id, text}`, in order. */
  async getWarnings(): Promise<{id: string | null; text: string}[]> {
    return Promise.all(
      (await this.items()).map(async (item) => ({
        id: await item.getAttribute('data-warning'),
        text: (await item.text()).trim(),
      })),
    );
  }
}
