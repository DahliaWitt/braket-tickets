import {ComponentHarness, HarnessPredicate} from '@angular/cdk/testing';
import {ZardSwitchHarness} from '@ui/components/primitives/switch/switch.harness';
import {VettingQuestionsEditorComponentHarness} from '@/features/admin/components/vetting-questions-editor/vetting-questions-editor.component.harness';

export class AdminCreateCommunityComponentHarness extends ComponentHarness {
  static hostSelector = 'app-admin-create-community';

  private readonly getNameInput = this.locatorFor('#name');
  private readonly getSlugInput = this.locatorFor('#slug');
  private readonly getEmailInput = this.locatorFor('#email');
  private readonly getContactInfoInput = this.locatorFor('#contactInfo');
  private readonly getDescriptionTextarea = this.locatorFor('#description');
  private readonly getPublicDirectoryToggle = this.locatorFor(
    new HarnessPredicate(ZardSwitchHarness, {
      selector: '[data-testid="public-directory-toggle"]',
    }),
  );
  private readonly getSaveButton = this.locatorFor(
    '[data-testid="save-community"]',
  );
  private readonly getAddQuestionButton = this.locatorFor(
    '[data-testid="add-question"]',
  );
  private readonly getVettingEditor = this.locatorFor(
    VettingQuestionsEditorComponentHarness,
  );
  private readonly getSlugError = this.locatorForOptional(
    '[data-testid="community-slug-error"]',
  );

  async setName(value: string): Promise<void> {
    const input = await this.getNameInput();
    await input.clear();
    if (value) await input.sendKeys(value);
  }

  async setSlug(value: string): Promise<void> {
    const input = await this.getSlugInput();
    await input.clear();
    if (value) await input.sendKeys(value);
  }

  async setEmail(value: string): Promise<void> {
    const input = await this.getEmailInput();
    await input.clear();
    if (value) await input.sendKeys(value);
  }

  async setContactInfo(value: string): Promise<void> {
    const input = await this.getContactInfoInput();
    await input.clear();
    if (value) await input.sendKeys(value);
  }

  async setDescription(value: string): Promise<void> {
    const textarea = await this.getDescriptionTextarea();
    await textarea.clear();
    if (value) await textarea.sendKeys(value);
  }

  async clickPublicDirectoryToggle(): Promise<void> {
    await (await this.getPublicDirectoryToggle()).toggle();
  }

  async isPublicDirectoryEnabled(): Promise<boolean> {
    return (await this.getPublicDirectoryToggle()).isChecked();
  }

  async isSaveDisabled(): Promise<boolean> {
    const button = await this.getSaveButton();
    return (await button.getAttribute('disabled')) !== null;
  }

  async clickSave(): Promise<void> {
    await (await this.getSaveButton()).click();
  }

  async clickAddQuestion(): Promise<void> {
    await (await this.getAddQuestionButton()).click();
  }

  async getVettingQuestionCount(): Promise<number> {
    return (await this.getVettingEditor()).getQuestionCount();
  }

  async getQuestionProblems(): Promise<string[]> {
    return (await this.getVettingEditor()).getProblems();
  }

  async isVettingEmptyVisible(): Promise<boolean> {
    return (await this.getVettingEditor()).isEmptyStateVisible();
  }

  async setQuestionText(index: number, value: string): Promise<void> {
    await (await this.getVettingEditor()).setQuestionText(index, value);
  }

  async getSlugErrorText(): Promise<string | null> {
    const el = await this.getSlugError();
    return el ? (await el.text()).trim() : null;
  }
}
