import {ComponentHarness} from '@angular/cdk/testing';
import {RichTextEditorHarness} from '../rich-text-editor/rich-text-editor.component.harness';

export class TicketReminderTabHarness extends ComponentHarness {
  static hostSelector = 'app-ticket-reminder-tab';

  private readonly getRecipientCount = this.locatorFor(
    '[data-testid="ticket-reminder-recipient-count"]',
  );
  private readonly getSendButton = this.locatorFor(
    '[data-testid="send-ticket-reminder"]',
  );
  private readonly getSubjectInput = this.locatorFor(
    '[data-testid="ticket-reminder-subject"]',
  );
  private readonly getMessageEditor = this.locatorFor(RichTextEditorHarness);
  private readonly getAudienceError = this.locatorForOptional(
    '[data-testid="ticket-reminder-audience-error"]',
  );

  private readonly getLatestReminder = this.locatorForOptional(
    '[data-testid="ticket-reminder-latest"]',
  );
  private readonly getSendToMissedButton = this.locatorForOptional(
    '[data-testid="ticket-reminder-send-to-missed"]',
  );

  async getRecipientCountText(): Promise<string> {
    const element = await this.getRecipientCount();
    return (await element.text()).trim();
  }

  async getAudienceErrorText(): Promise<string | null> {
    const element = await this.getAudienceError();
    if (!element) return null;
    return (await element.text()).trim();
  }

  /** Status of the newest reminder, or null when none has been sent. */
  async getLatestReminderText(): Promise<string | null> {
    const element = await this.getLatestReminder();
    if (!element) return null;
    return (await element.text()).replace(/\s+/g, ' ').trim();
  }

  async clickSendToMissed(): Promise<void> {
    const button = await this.getSendToMissedButton();
    if (!button) throw new Error('Send to missed button not found');
    await button.click();
  }

  async isSendDisabled(): Promise<boolean> {
    const button = await this.getSendButton();
    return (await button.getAttribute('disabled')) !== null;
  }

  async setSubject(value: string): Promise<void> {
    const input = await this.getSubjectInput();
    await input.clear();
    await input.sendKeys(value);
  }

  /** Returns the CDK harness for the embedded rich-text message editor. */
  async getMessageEditorHarness(): Promise<RichTextEditorHarness> {
    return this.getMessageEditor();
  }

  /** Serialized ProseMirror JSON currently held by the message editor. */
  async getMessageJson(): Promise<string> {
    return (await this.getMessageEditor()).getSerializedJson();
  }
}
