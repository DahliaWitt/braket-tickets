import {ChangeDetectionStrategy, Component, input, output} from '@angular/core';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSelectComponent} from '@ui/components/primitives/select/select.component';
import {ZardSelectItemComponent} from '@ui/components/primitives/select/select-item.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {readInputChecked, readInputValue} from '@ui/utils/dom-event';
import {
  needsVettingOptions,
  type VettingQuestionProblem,
} from '@shared/domain/vetting-question';
import {
  isVettingQuestionType,
  moveVettingQuestion,
  onVettingQuestionFieldChange,
  onVettingQuestionRequiredChange,
  onVettingQuestionTypeChange,
  removeVettingQuestion,
  type VettingQuestionFormValue,
} from './vetting-questions.helpers';

@Component({
  selector: 'app-vetting-questions-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ZardButtonComponent,
    ZardIconComponent,
    ZardSelectComponent,
    ZardSelectItemComponent,
    ZardInputDirective,
    ZardTooltipDirective,
  ],
  template: `
    <div class="ph-no-capture space-y-4">
      @for (question of questions(); track question.id; let i = $index) {
        @let problem = problems().get(question.id);
        <div
          data-testid="vetting-question"
          class="group space-y-4 rounded-lg border border-border bg-muted/50 p-4"
        >
          <div class="flex items-start gap-4">
            <div class="min-w-0 flex-1 space-y-4">
              <div class="grid gap-4 md:grid-cols-12">
                <div class="space-y-2 md:col-span-8">
                  <label
                    [for]="fieldId('question', i)"
                    class="mono-label pl-1 text-xs text-muted-foreground"
                    >Question</label
                  >
                  <input
                    zInput
                    data-testid="vetting-question-input"
                    autocomplete="off"
                    [id]="fieldId('question', i)"
                    [zStatus]="
                      problem?.field === 'question' ? 'error' : undefined
                    "
                    [value]="question.question"
                    placeholder="E.g., Why do you want to join?"
                    (input)="onFieldChange(i, 'question', $event)"
                  />
                </div>
                <div class="space-y-2 md:col-span-4">
                  <span
                    [id]="fieldId('type', i)"
                    class="mono-label block pl-1 text-xs text-muted-foreground"
                    >Type</span
                  >
                  <z-select
                    [zValue]="question.type || 'text'"
                    [zAriaLabelledBy]="fieldId('type', i)"
                    zPlaceholder="Select question type"
                    class="w-full font-sans [&_button]:h-11"
                    (zSelectionChange)="onTypeChange(i, $event)"
                  >
                    <z-select-item zValue="text">Short Text</z-select-item>
                    <z-select-item zValue="long_text">Long Text</z-select-item>
                    <z-select-item zValue="boolean">Yes/No</z-select-item>
                    <z-select-item zValue="select">Dropdown</z-select-item>
                    <z-select-item zValue="checkbox">Checkboxes</z-select-item>
                  </z-select>
                </div>
              </div>

              @if (needsOptions(question.type)) {
                <div class="space-y-2">
                  <label
                    [for]="fieldId('options', i)"
                    class="mono-label pl-1 text-xs text-muted-foreground"
                    >Options (comma separated)</label
                  >
                  <input
                    zInput
                    data-testid="vetting-options-input"
                    autocomplete="off"
                    [id]="fieldId('options', i)"
                    [zStatus]="
                      problem?.field === 'options' ? 'error' : undefined
                    "
                    [value]="question.optionsString"
                    placeholder="Option 1, Option 2, ..."
                    (input)="onFieldChange(i, 'optionsString', $event)"
                  />
                </div>
              }

              <div class="flex items-center gap-2">
                <input
                  type="checkbox"
                  [checked]="question.required"
                  [id]="fieldId('req', i)"
                  (change)="onRequiredChange(i, $event)"
                  class="h-6 w-6 rounded border-border bg-muted text-primary accent-primary focus:ring-primary/30"
                />
                <label
                  [for]="fieldId('req', i)"
                  class="mono-label cursor-pointer text-xs text-muted-foreground select-none"
                  >Required Question</label
                >
              </div>

              @if (problem) {
                <p
                  [id]="fieldId(problem.field, i) + '-error'"
                  data-testid="question-problem"
                  role="alert"
                  class="pl-1 font-sans text-xs text-destructive-text"
                >
                  {{ problem.message }}
                </p>
              }
            </div>
            <div class="flex shrink-0 flex-col gap-1">
              @if (allowReorder()) {
                <button
                  z-button
                  zType="ghost"
                  zSize="sm"
                  type="button"
                  (click)="onMove(i, -1)"
                  [zDisabled]="i === 0"
                  [attr.aria-label]="'Move question ' + (i + 1) + ' up'"
                  [zTooltip]="'Move question up'"
                >
                  <z-icon zType="chevron-up" class="h-4 w-4" />
                </button>
                <button
                  z-button
                  zType="ghost"
                  zSize="sm"
                  type="button"
                  (click)="onMove(i, 1)"
                  [zDisabled]="i === questions().length - 1"
                  [attr.aria-label]="'Move question ' + (i + 1) + ' down'"
                  [zTooltip]="'Move question down'"
                >
                  <z-icon zType="chevron-down" class="h-4 w-4" />
                </button>
              }
              <button
                z-button
                zType="ghost"
                zSize="sm"
                type="button"
                (click)="onRemove(i)"
                [attr.aria-label]="'Remove question ' + (i + 1)"
                [zTooltip]="'Remove question'"
                class="text-muted-foreground hover:text-destructive-text"
              >
                <z-icon zType="x" class="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      } @empty {
        <div
          data-testid="vetting-empty"
          class="rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground"
        >
          {{ emptyMessage() }}
        </div>
      }
    </div>
  `,
})
export class VettingQuestionsEditorComponent {
  readonly questions = input.required<readonly VettingQuestionFormValue[]>();
  readonly problems = input<ReadonlyMap<string, VettingQuestionProblem>>(
    new Map(),
  );
  readonly idPrefix = input<string>('');
  readonly allowReorder = input<boolean>(true);
  readonly emptyMessage = input<string>(
    'No vetting questions yet. Add your first question to start screening applicants.',
  );

  readonly questionsChange = output<VettingQuestionFormValue[]>();

  protected readonly needsOptions = needsVettingOptions;

  protected fieldId(name: string, index: number): string {
    const prefix = this.idPrefix();
    return prefix ? `${prefix}-${name}-${index}` : `${name}-${index}`;
  }

  protected onFieldChange(
    index: number,
    field: 'question' | 'optionsString',
    event: Event,
  ): void {
    const value = readInputValue(event.target);
    if (value === null) return;
    this.questionsChange.emit(
      onVettingQuestionFieldChange(this.questions(), index, field, value),
    );
  }

  protected onTypeChange(index: number, value: string | string[]): void {
    if (typeof value !== 'string' || !isVettingQuestionType(value)) return;
    this.questionsChange.emit(
      onVettingQuestionTypeChange(this.questions(), index, value),
    );
  }

  protected onRequiredChange(index: number, event: Event): void {
    const checked = readInputChecked(event.target);
    if (checked === null) return;
    this.questionsChange.emit(
      onVettingQuestionRequiredChange(this.questions(), index, checked),
    );
  }

  protected onMove(index: number, direction: -1 | 1): void {
    this.questionsChange.emit(
      moveVettingQuestion(this.questions(), index, direction),
    );
  }

  protected onRemove(index: number): void {
    this.questionsChange.emit(removeVettingQuestion(this.questions(), index));
  }
}
