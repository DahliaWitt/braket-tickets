import {ComponentHarness} from '@angular/cdk/testing';

/** Tier visibility warnings, wherever they are shown. */
export class TicketTierVisibilityWarningsHarness extends ComponentHarness {
  static hostSelector = 'app-ticket-tier-visibility-warnings';

  private readonly items = this.locatorForAll(
    '[data-testid="ticket-tier-visibility-warning"]',
  );
  private readonly texts = this.locatorForAll(
    '[data-testid="ticket-tier-visibility-warning-text"]',
  );
  private readonly accessButtons = this.locatorForAll(
    '[data-testid="ticket-tier-visibility-warning-access"]',
  );

  /** Each warning as `{id, text}`, in order, without the screen-reader prefix. */
  async getWarnings(): Promise<{id: string | null; text: string}[]> {
    const items = await this.items();
    const texts = await this.texts();
    return Promise.all(
      items.map(async (item, index) => ({
        id: await item.getAttribute('data-warning'),
        text: ((await texts[index]?.text()) ?? '')
          .trim()
          .replace(/^warning:\s*/, ''),
      })),
    );
  }

  /** Each warning's text as a screen reader starts it ("warning: ..."). */
  async getSpokenWarnings(): Promise<string[]> {
    return Promise.all(
      (await this.texts()).map(async (text) =>
        (await text.text()).trim().replace(/\s+/g, ' '),
      ),
    );
  }

  /** Whether the warnings form a polite live region. */
  async getRole(): Promise<string | null> {
    return (await this.host()).getAttribute('role');
  }

  /** Labels of the "go to who can buy" buttons, one per warning when offered. */
  async getAccessLinkLabels(): Promise<string[]> {
    return Promise.all(
      (await this.accessButtons()).map(async (button) =>
        (await button.text()).trim(),
      ),
    );
  }

  /** Clicks the first warning's "go to who can buy" button. */
  async goToAccess(): Promise<void> {
    const [button] = await this.accessButtons();
    if (!button) throw new Error('No "go to who can buy" button is offered');
    await button.click();
  }
}
