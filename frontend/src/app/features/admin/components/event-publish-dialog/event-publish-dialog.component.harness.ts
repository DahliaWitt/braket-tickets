import {ComponentHarness, TestKey} from '@angular/cdk/testing';

export class EventPublishDialogComponentHarness extends ComponentHarness {
  static hostSelector = 'app-event-publish-dialog';

  private getCancelButton = this.locatorFor(
    '[data-testid="publish-dialog-cancel"]',
  );
  private getConfirmButton = this.locatorFor(
    '[data-testid="publish-dialog-confirm"]',
  );
  private getScheduleDateInput = this.locatorForOptional(
    '[data-testid="schedule-date"]',
  );
  private getScheduleTimeInput = this.locatorForOptional(
    '[data-testid="schedule-time"]',
  );
  private getRecipientCountEl = this.locatorForOptional(
    '[data-testid="recipient-count"]',
  );
  private getLastSentEl = this.locatorForOptional(
    '[data-testid="announcement-last-sent"]',
  );
  private getAnnouncementRadios = this.locatorForAll(
    'input[name="announcement"]',
  );

  private async getAnnouncementRadio(choice: 'skip' | 'now' | 'scheduled') {
    const radios = await this.getAnnouncementRadios();
    for (const radio of radios) {
      const value = await radio.getProperty<string>('value');
      if (value === choice) {
        return radio;
      }
    }
    throw new Error(`Announcement radio option "${choice}" not found`);
  }

  async isCancelFocused(): Promise<boolean> {
    return (await this.getCancelButton()).isFocused();
  }

  async clickCancel(): Promise<void> {
    await (await this.getCancelButton()).click();
  }

  async clickConfirm(): Promise<void> {
    await (await this.getConfirmButton()).click();
  }

  async clickBackdrop(): Promise<void> {
    const backdrop = await this.documentRootLocatorFactory().locatorFor(
      '.cdk-overlay-backdrop',
    )();
    await backdrop.click();
  }

  async selectAnnouncementChoice(
    choice: 'skip' | 'now' | 'scheduled',
  ): Promise<void> {
    const radio = await this.getAnnouncementRadio(choice);
    await radio.click();
  }

  async keydownAnnouncementChoice(
    choice: 'skip' | 'now' | 'scheduled',
    key: ' ' | 'Escape',
  ): Promise<void> {
    const radio = await this.getAnnouncementRadio(choice);
    await radio.sendKeys(key === 'Escape' ? TestKey.ESCAPE : key);
  }

  async clickAnnouncementChoiceLabel(
    choice: 'skip' | 'now' | 'scheduled',
  ): Promise<void> {
    const label = await this.locatorFor(
      `[data-testid="announcement-${choice}-label"]`,
    )();
    await label.click();
  }

  async getSelectedAnnouncementChoice(): Promise<string | null> {
    const radios = await this.getAnnouncementRadios();
    for (const radio of radios) {
      const checked = await radio.getProperty<boolean>('checked');
      if (checked) {
        return radio.getProperty<string>('value');
      }
    }
    return null;
  }

  async isScheduleDateInputVisible(): Promise<boolean> {
    return (await this.getScheduleDateInput()) !== null;
  }

  async setScheduleDate(isoDate: string): Promise<void> {
    const input = await this.getScheduleDateInput();
    if (!input)
      throw new Error(
        'Schedule date input not visible — select "scheduled" first',
      );
    await input.setInputValue(isoDate);
    await input.dispatchEvent('change');
  }

  async setScheduleTime(time: string): Promise<void> {
    const input = await this.getScheduleTimeInput();
    if (!input)
      throw new Error(
        'Schedule time input not visible — select "scheduled" first',
      );
    await input.setInputValue(time);
    await input.dispatchEvent('input');
  }

  async getRecipientCount(): Promise<number | null> {
    const el = await this.getRecipientCountEl();
    return el ? Number.parseInt(await el.text(), 10) : null;
  }

  async retryRecipientCount(): Promise<void> {
    const button = await this.locatorFor(
      '[data-testid="recipient-count-retry"]',
    )();
    await button.click();
  }

  async getLastSentText(): Promise<string | null> {
    const el = await this.getLastSentEl();
    return el ? el.text() : null;
  }
}
