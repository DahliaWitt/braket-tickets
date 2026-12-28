import {ComponentHarness} from '@angular/cdk/testing';

export class AuditLogTableHarness extends ComponentHarness {
  static hostSelector = 'app-audit-log-table';

  private readonly getRowEls = this.locatorForAll(
    '[data-testid="audit-log-row"]',
  );
  private readonly getRowLinkEls = this.locatorForAll(
    '[data-testid="audit-log-row"] a',
  );
  private readonly getTimeSelect = this.locatorFor(
    '[data-testid="filter-time-window"]',
  );
  private readonly getLoadMoreEl = this.locatorForOptional(
    '[data-testid="load-more-button"]',
  );
  private readonly getEmptyEl = this.locatorForOptional(
    '[data-testid="empty-state"]',
  );
  private readonly getSkeletonEls = this.locatorForAll(
    '[data-testid="skeleton-row"]',
  );

  async getRowTexts(): Promise<string[]> {
    return Promise.all((await this.getRowEls()).map((row) => row.text()));
  }

  /** Where each entry about an event links to. */
  async getRowLinks(): Promise<(string | null)[]> {
    const links = await this.getRowLinkEls();
    return Promise.all(links.map((link) => link.getAttribute('href')));
  }

  /** Picks a time window by its position in the list. */
  async selectTimeWindow(index: number): Promise<void> {
    await (await this.getTimeSelect()).selectOptions(index);
  }

  async clickLoadMore(): Promise<void> {
    await (await this.getLoadMoreEl())?.click();
  }

  async hasLoadMoreButton(): Promise<boolean> {
    return (await this.getLoadMoreEl()) !== null;
  }

  async hasEmptyState(): Promise<boolean> {
    return (await this.getEmptyEl()) !== null;
  }

  async hasSkeletons(): Promise<boolean> {
    return (await this.getSkeletonEls()).length > 0;
  }
}
