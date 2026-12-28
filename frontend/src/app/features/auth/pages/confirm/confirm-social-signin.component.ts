import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {AuthService} from '@/core/services/auth.service';
import {sanitizeInternalReturnUrl} from '@/core/services/auth-navigation';
import {ConfirmationStateComponent} from '@ui/components/composites/confirmation-state/confirmation-state.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {AuthConfirmShellComponent} from './auth-confirm-shell.component';
import {injectAuthReadyRedirect} from './auth-ready-redirect';
import {resolveConfirmOAuthCallback} from './confirm-oauth-callback';

type ConfirmState = 'loading' | 'success' | 'error';

@Component({
  selector: 'app-confirm-social-signin',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ZardButtonComponent,
    AuthConfirmShellComponent,
    ConfirmationStateComponent,
  ],
  template: `
    <app-auth-confirm-shell>
      @switch (state()) {
        @case ('loading') {
          <app-confirmation-state
            icon="loader-circle"
            title="Signing you in..."
            description="This should only take a second."
            variant="loading"
            [loading]="true"
          />
        }
        @case ('success') {
          <app-confirmation-state
            icon="check"
            title="You're signed in"
            variant="success"
          >
            <button
              z-button
              type="button"
              class="w-full font-display tracking-wider uppercase"
              (click)="continueToApp()"
            >
              Continue
            </button>
          </app-confirmation-state>
        }
        @case ('error') {
          <app-confirmation-state
            icon="x"
            title="Authentication unavailable"
            [description]="error() ?? ''"
            variant="error"
          >
            <a
              routerLink="/login"
              z-button
              zType="ghost"
              class="w-full border border-border font-mono text-xs tracking-widest text-muted-foreground lowercase"
            >
              Back to Auth
            </a>
          </app-confirmation-state>
        }
      }
    </app-auth-confirm-shell>
  `,
})
export class ConfirmSocialSigninComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly initialized = signal(false);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });

  readonly state = signal<ConfirmState>('loading');
  readonly error = signal<string | null>(null);

  private readonly redirect = injectAuthReadyRedirect({
    when: () => this.state() === 'success',
    navigate: () => this.router.navigateByUrl(this.resolveReturnUrl()),
  });

  constructor() {
    effect(() => {
      const alreadyInitialized = untracked(() => this.initialized());
      const queryParamMap = this.queryParamMap();
      const callbackError = queryParamMap.get('error') ?? undefined;
      const ott = queryParamMap.get('ott') ?? undefined;
      if (alreadyInitialized) {
        return;
      }

      this.initialized.set(true);
      void this.initialize(callbackError, ott);
    });
  }

  async continueToApp(): Promise<void> {
    await this.redirect.redirectNow();
  }

  private async initialize(
    callbackError: string | undefined,
    ott: string | undefined,
  ): Promise<void> {
    const outcome = await resolveConfirmOAuthCallback({
      auth: this.auth,
      callbackError,
      ott,
      callbackErrorMessage: 'Sign-in could not be completed. Please try again.',
      missingOttMessage:
        'This sign-in link is invalid or expired. Please try again.',
      fallbackErrorMessage: 'Sign-in could not be completed. Please try again.',
    });

    if (!outcome.ok) {
      this.error.set(outcome.errorMessage);
      this.state.set('error');
      return;
    }

    if (outcome.result.completionState.requiresSocialSignupCompletion) {
      await this.router.navigate(['/confirm/social-signup-complete'], {
        queryParams: {
          returnUrl: this.resolveReturnUrl(),
        },
        replaceUrl: true,
      });
      return;
    }

    this.state.set('success');
    await this.redirect.tryRedirectIfReady();
  }

  private resolveReturnUrl(): string {
    return sanitizeInternalReturnUrl(this.queryParamMap().get('returnUrl'));
  }
}
