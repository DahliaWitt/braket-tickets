import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import {type Field, FormField} from '@angular/forms/signals';
import {cva, type VariantProps} from 'class-variance-authority';

import {ZardFormMessageComponent} from '@ui/components/primitives/form-field/form-field.component';
import {formLabelVariants} from '@ui/components/primitives/form-field/form-field.variants';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';

const labelVariants = cva('', {
  variants: {
    variant: {
      default: formLabelVariants(),
      compact: 'mono-label text-2xs text-muted-foreground',
      reset: 'font-mono text-xs tracking-wider text-muted-foreground uppercase',
    },
  },
});

@Component({
  selector: 'bra-password-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    ZardInputDirective,
    ZardIconComponent,
    ZardFormMessageComponent,
  ],
  host: {class: 'block ph-no-capture'},
  template: `
    <div
      class="items-baseline justify-between has-[button]:mb-2 has-[button]:flex"
    >
      <label [for]="inputId()" [class]="labelClass()">{{ label() }}</label>
      <ng-content select="[passwordAction]" />
    </div>
    <div class="relative">
      <input
        zInput
        [id]="inputId()"
        [type]="visible() ? 'text' : 'password'"
        [formField]="field()"
        [attr.autocomplete]="autocomplete()"
        [zStatus]="invalid() ? 'error' : undefined"
        ph-no-capture="true"
        [class]="
          variant() === 'compact'
            ? 'ph-no-capture px-4 py-3 pr-10 font-mono text-sm'
            : 'ph-no-capture pr-10 font-sans'
        "
      />
      <button
        type="button"
        class="absolute top-1/2 right-2 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-4 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        [attr.aria-label]="toggleLabel()"
        [attr.aria-controls]="inputId()"
        (click)="visible.set(!visible())"
      >
        <z-icon [zType]="visible() ? 'eye-off' : 'eye'" class="h-4 w-4" />
      </button>
    </div>
    @if (invalid()) {
      <div
        [id]="inputId() + '-error'"
        z-form-message
        zType="error"
        [class]="variant() === 'compact' ? 'mt-1' : 'mt-2'"
      >
        <ng-content />
      </div>
    }
  `,
})
export class BraPasswordFieldComponent {
  readonly inputId = input.required<string>();
  readonly label = input.required<string>();
  readonly field = input.required<Field<string>>();
  readonly autocomplete = input.required<'current-password' | 'new-password'>();
  readonly invalid = input(false);
  readonly variant =
    input<VariantProps<typeof labelVariants>['variant']>('default');

  protected readonly visible = signal(false);
  protected readonly labelClass = computed(() =>
    labelVariants({variant: this.variant()}),
  );
  protected readonly toggleLabel = computed(
    () => (this.visible() ? 'Hide ' : 'Show ') + this.label().toLowerCase(),
  );
}
