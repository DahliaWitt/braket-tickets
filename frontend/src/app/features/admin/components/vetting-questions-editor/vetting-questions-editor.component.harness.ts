import {ComponentHarness} from '@angular/cdk/testing';
import {ZardSelectComponentHarness} from '@ui/components/primitives/select/select.component.harness';

export class VettingQuestionsEditorComponentHarness extends ComponentHarness {
  static hostSelector = 'app-vetting-questions-editor';

  private readonly getQuestionCards = this.locatorForAll(
    '[data-testid="vetting-question"]',
  );
  private readonly getQuestionInputs = this.locatorForAll(
    '[data-testid="vetting-question-input"]',
  );
  private readonly getProblemElements = this.locatorForAll(
    '[data-testid="question-problem"]',
  );
  private readonly getEmptyState = this.locatorForOptional(
    '[data-testid="vetting-empty"]',
  );
  private readonly getTypeSelects = this.locatorForAll(
    ZardSelectComponentHarness,
  );

  async getQuestionCount(): Promise<number> {
    return (await this.getQuestionCards()).length;
  }

  async isEmptyStateVisible(): Promise<boolean> {
    return (await this.getEmptyState()) !== null;
  }

  async getProblems(): Promise<string[]> {
    const problems = await this.getProblemElements();
    return Promise.all(problems.map((problem) => problem.text()));
  }

  async getQuestionText(index: number): Promise<string> {
    const inputs = await this.getQuestionInputs();
    const input = inputs[index];
    if (!input) throw new Error(`Question input ${index} not found`);
    return (await input.getProperty<string>('value')) ?? '';
  }

  async setQuestionText(index: number, value: string): Promise<void> {
    const inputs = await this.getQuestionInputs();
    const input = inputs[index];
    if (!input) throw new Error(`Question input ${index} not found`);
    await input.clear();
    if (value) {
      await input.sendKeys(value);
    }
  }

  async getOptionsText(index: number): Promise<string> {
    const input = await this.locatorFor(
      `[data-testid="vetting-options-input"][id$="options-${index}"]`,
    )();
    return (await input.getProperty<string>('value')) ?? '';
  }

  async setOptionsText(index: number, value: string): Promise<void> {
    const input = await this.locatorFor(
      `[data-testid="vetting-options-input"][id$="options-${index}"]`,
    )();
    await input.clear();
    if (value) {
      await input.sendKeys(value);
    }
  }

  async getQuestionTypeText(index: number): Promise<string> {
    const selects = await this.getTypeSelects();
    const select = selects[index];
    if (!select) throw new Error(`Question type select ${index} not found`);
    return select.getSelectedText();
  }

  async selectQuestionTypeByValue(index: number, value: string): Promise<void> {
    const selects = await this.getTypeSelects();
    const select = selects[index];
    if (!select) throw new Error(`Question type select ${index} not found`);
    await select.selectOptionByValue(value);
  }

  async clickRemoveQuestion(index: number): Promise<void> {
    const btn = await this.locatorFor(
      `button[aria-label="Remove question ${index + 1}"]`,
    )();
    await btn.click();
  }
}
