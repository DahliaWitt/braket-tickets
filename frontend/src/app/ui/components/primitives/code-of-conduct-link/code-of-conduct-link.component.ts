import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  ViewEncapsulation,
} from '@angular/core';

import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';

@Component({
  selector: 'bra-code-of-conduct-link',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  imports: [ZardIconComponent],
  template: `
    <button
      type="button"
      data-testid="code-of-conduct-link"
      (click)="open()"
      class="cursor-pointer border-none bg-transparent p-0 {{
        inline()
          ? 'text-primary underline hover:text-foreground'
          : 'group inline-flex min-h-6 items-center gap-1.5 font-mono text-2xs tracking-widest text-muted-foreground uppercase transition-colors hover:text-secondary'
      }}"
    >
      @if (inline()) {
        Code of Conduct
      } @else {
        <z-icon
          zType="book-open-text"
          class="h-3.5 w-3.5 text-muted-foreground transition-colors group-hover:text-secondary-text"
        />
        <span
          class="underline decoration-muted-foreground/30 underline-offset-4 transition-colors group-hover:decoration-secondary/50"
        >
          code of conduct
        </span>
      }
    </button>
  `,
})
export class BraCodeOfConductLinkComponent {
  private readonly dialog = inject(BraDialogService);

  readonly codeOfConduct = input.required<string>();
  readonly inline = input(false, {transform: booleanAttribute});

  open(): void {
    this.dialog.create({
      zTitle: 'Code of Conduct',
      zContent: this.codeOfConduct(),
      zOkText: 'Close',
      zCancelText: null,
      zWidth: 'min(600px, calc(100vw - 2rem))',
      // Let long policies scroll between the title and the Close button.
      zCustomClasses: 'flex flex-col wrap-anywhere whitespace-pre-wrap',
    });
  }
}
