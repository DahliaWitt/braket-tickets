import {Combobox, ComboboxPopup, ComboboxWidget} from '@angular/aria/combobox';
import {Listbox, Option} from '@angular/aria/listbox';
import {
  CdkConnectedOverlay,
  type ConnectedPosition,
} from '@angular/cdk/overlay';
import {
  afterRenderEffect,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  model,
  output,
  viewChild,
} from '@angular/core';
import type {FormValueControl} from '@angular/forms/signals';

import type {ClassValue} from 'clsx';

import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {mergeClasses} from '@ui/utils/merge-classes';

export interface ZardSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

/**
 * Single select built on Angular Aria's combobox and listbox.
 * Works with `[(value)]`, `[value]` + `(valueChange)`, or Signal Forms `[formField]`.
 */
@Component({
  selector: 'z-select',
  imports: [
    CdkConnectedOverlay,
    Combobox,
    ComboboxPopup,
    ComboboxWidget,
    Listbox,
    Option,
    ZardIconComponent,
  ],
  template: `
    <button
      type="button"
      ngCombobox
      #combobox="ngCombobox"
      [(expanded)]="expanded"
      [preserveContent]="true"
      [disabled]="disabled()"
      [softDisabled]="false"
      [attr.aria-label]="zAriaLabel() || null"
      [attr.aria-labelledby]="zAriaLabelledBy() || null"
      [attr.aria-required]="required() || null"
      [attr.aria-invalid]="(invalid() && touched()) || null"
      class="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-4 py-2 text-base text-foreground shadow-xs outline-hidden transition-colors hover:border-ring hover:bg-primary/5 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20"
    >
      @if (selectedLabel(); as label) {
        <span class="truncate">{{ label }}</span>
      } @else {
        <span class="truncate text-muted-foreground" data-slot="placeholder">{{
          zPlaceholder()
        }}</span>
      }
      <z-icon
        zType="chevron-down"
        class="pointer-events-none size-4 shrink-0 text-muted-foreground opacity-50"
        aria-hidden="true"
      />
    </button>

    <!--
      The popup wraps the overlay, not the other way round, so the overlay
      measures a rendered list when it picks a side. Focus stays on the button,
      so a press inside the list must not move it. The height cap leaves room
      above or below the button on short screens.
    -->
    <ng-template ngComboboxPopup [combobox]="combobox">
      <ng-template
        [cdkConnectedOverlay]="{
          origin: combobox.element,
          usePopover: 'inline',
          matchWidth: true,
        }"
        [cdkConnectedOverlayOpen]="expanded()"
        [cdkConnectedOverlayPositions]="positions"
      >
        <div
          ngComboboxWidget
          ngListbox
          #listbox="ngListbox"
          [tabindex]="-1"
          focusMode="activedescendant"
          selectionMode="explicit"
          [disabled]="disabled()"
          [value]="selection()"
          (valueChange)="select($event)"
          (mousedown)="$event.preventDefault()"
          [activeDescendant]="listbox.activeDescendant()"
          data-state="open"
          class="max-h-[min(24rem,calc(50dvh-1.75rem))] w-max min-w-full overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-hidden duration-150"
          animate.enter="animate-in fade-in-0 zoom-in-95"
          animate.leave="animate-out fade-out-0 zoom-out-95"
        >
          @for (option of zOptions(); track option.value) {
            <div
              ngOption
              #item="ngOption"
              [value]="option.value"
              [label]="option.label"
              [disabled]="option.disabled ?? false"
              class="mb-0.5 flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-sm text-nowrap select-none hover:bg-primary/10 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-selected:bg-primary aria-selected:text-primary-foreground data-[active=true]:not-aria-selected:bg-primary/10"
            >
              {{ option.label }}
              @if (item.selected()) {
                <z-icon
                  zType="check"
                  class="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              }
            </div>
          }
        </div>
      </ng-template>
    </ng-template>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class]': 'classes()',
    '(focusout)': 'touch.emit()',
  },
})
export class ZardSelectComponent implements FormValueControl<string> {
  readonly zOptions = input.required<readonly ZardSelectOption[]>();
  readonly zPlaceholder = input('Select an option...');
  readonly zAriaLabel = input('');
  readonly zAriaLabelledBy = input('');
  readonly class = input<ClassValue>('');

  readonly value = model('');
  readonly disabled = input(false, {transform: booleanAttribute});
  readonly required = input(false, {transform: booleanAttribute});
  readonly invalid = input(false, {transform: booleanAttribute});
  readonly touched = input(false, {transform: booleanAttribute});
  readonly touch = output<void>();

  /** Closes when `disabled` changes: Firefox fires no focusout to close it. */
  protected readonly expanded = linkedSignal({
    source: this.disabled,
    computation: () => false,
  });
  private readonly selectedOption = computed(() =>
    this.zOptions().find((o) => o.value === this.value()),
  );
  protected readonly selectedLabel = computed(
    () => this.selectedOption()?.label ?? this.value(),
  );
  /** Aria drops values that match no option and reports it as a change. */
  protected readonly selection = computed(() =>
    this.selectedOption() ? [this.value()] : [],
  );
  protected readonly classes = computed(() =>
    mergeClasses('relative inline-block w-full', this.class()),
  );
  protected readonly positions: ConnectedPosition[] = [
    {
      originX: 'start',
      originY: 'bottom',
      overlayX: 'start',
      overlayY: 'top',
      offsetY: 4,
    },
    {
      originX: 'start',
      originY: 'top',
      overlayX: 'start',
      overlayY: 'bottom',
      offsetY: -4,
    },
  ];

  private readonly combobox = viewChild.required(Combobox);
  private readonly listbox = viewChild(Listbox);

  constructor() {
    afterRenderEffect(() => this.listbox()?.scrollActiveItemIntoView());
  }

  focus(options?: FocusOptions): void {
    this.combobox().element.focus(options);
  }

  /** Aria reports an empty selection when the current option is picked again. */
  protected select([value]: string[]): void {
    if (value !== undefined) this.value.set(value);
    this.expanded.set(false);
  }
}
