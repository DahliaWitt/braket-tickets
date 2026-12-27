import {ChangeDetectionStrategy, Component, input} from '@angular/core';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';

/**
 * Shared full-viewport card shell for auth confirmation & onboarding pages
 * under `/confirm/*`.
 */
@Component({
  selector: 'app-auth-confirm-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardCardComponent],
  template: `
    <div
      class="bg-waterfall ph-no-capture flex min-h-screen items-center justify-center bg-background p-4 selection:bg-primary selection:text-primary-foreground"
    >
      <z-card
        class="relative z-10 w-full max-w-md animate-in border-border duration-300 ease-out fade-in slide-in-from-bottom-2"
      >
        <div
          [class]="centered() ? 'space-y-6 p-6 text-center' : 'space-y-6 p-6'"
        >
          <ng-content />
        </div>
      </z-card>
    </div>
  `,
})
export class AuthConfirmShellComponent {
  readonly centered = input(true);
}
