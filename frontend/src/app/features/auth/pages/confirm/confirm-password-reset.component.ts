import {
  Component,
  inject,
  signal,
  ChangeDetectionStrategy,
  computed,
  type OnInit,
} from '@angular/core';
import {
  form,
  required,
  minLength,
  maxLength,
  type MaybeFieldTree,
} from '@angular/forms/signals';
import {toSignal} from '@angular/core/rxjs-interop';
import {ActivatedRoute, RouterLink} from '@angular/router';
import {PasswordService} from '@/core/services/password.service';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {BraPasswordFieldComponent} from '@ui/components/composites/password-field/password-field.component';
import {ConfirmationStateComponent} from '@ui/components/composites/confirmation-state/confirmation-state.component';
import {
  isSignalFormFieldInvalid,
  signalFormFieldHasError,
} from '@/utils/signal-form';

type ConfirmState = 'form' | 'loading' | 'success' | 'error';
const RESET_TOKEN_PATTERN = /^[A-Za-z0-9]{24}$/;
const INVALID_RESET_LINK_MESSAGE =
  'Invalid reset link. Please request a new one.';
const MISSING_RESET_TOKEN_MESSAGE = 'Invalid reset link. No token provided.';

@Component({
  selector: 'app-confirm-password-reset',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ZardButtonComponent,
    ZardCardComponent,
    BraPasswordFieldComponent,
    ConfirmationStateComponent,
  ],
  template: `
    <div
      class="bg-waterfall ph-no-capture flex min-h-screen items-center justify-center bg-background p-4 selection:bg-primary selection:text-primary-foreground"
    >
      <z-card
        class="relative z-10 w-full max-w-md animate-in border-border duration-300 ease-out fade-in slide-in-from-bottom-2"
      >
        <div class="space-y-6 p-6">
          @switch (state()) {
            @case ('form') {
              <div class="space-y-2 text-center">
                <h2
                  class="font-display text-xl tracking-wide text-foreground uppercase"
                >
                  Reset Your Password
                </h2>
                <p class="font-sans text-sm text-muted-foreground">
                  Enter your new password below.
                </p>
              </div>

              <form
                (submit)="onSubmit(); $event.preventDefault()"
                class="space-y-4"
              >
                <bra-password-field
                  inputId="password"
                  label="New Password"
                  [field]="f.password"
                  autocomplete="new-password"
                  variant="reset"
                  [invalid]="isFieldInvalid(f.password)"
                >
                  @if (hasError(f.password, 'required')) {
                    Password is required
                  } @else if (hasError(f.password, 'minlength')) {
                    Must be at least 8 characters
                  } @else if (hasError(f.password, 'maxLength')) {
                    Must be 72 characters or fewer
                  }
                </bra-password-field>

                <bra-password-field
                  inputId="passwordConfirm"
                  label="Confirm Password"
                  [field]="f.passwordConfirm"
                  autocomplete="new-password"
                  variant="reset"
                  [invalid]="
                    isFieldInvalid(f.passwordConfirm) ||
                    (passwordsMismatch() && submitted())
                  "
                >
                  @if (hasError(f.passwordConfirm, 'required')) {
                    Password is required
                  } @else if (passwordsMismatch()) {
                    Passwords do not match
                  }
                </bra-password-field>

                @if (error()) {
                  <div
                    id="form-error"
                    role="alert"
                    class="border border-destructive/20 bg-destructive/10 p-3 font-mono text-xs text-destructive-text"
                  >
                    ERROR: {{ error() }}
                  </div>
                }

                <button
                  id="submit-button"
                  z-button
                  type="submit"
                  zType="default"
                  [zLoading]="loading()"
                  [zDisabled]="loading()"
                  class="w-full font-display tracking-wider uppercase"
                >
                  Reset Password
                </button>
              </form>
            }
            @case ('loading') {
              <div class="text-center">
                <app-confirmation-state
                  icon="loader-circle"
                  title="Resetting password..."
                  variant="loading"
                  [loading]="true"
                />
              </div>
            }
            @case ('success') {
              <div class="text-center">
                <app-confirmation-state
                  iconId="success-icon"
                  icon="check"
                  title="password reset"
                  description="Your password has been reset. You can now log in with your new password."
                  variant="success"
                >
                  <a
                    id="login-link"
                    routerLink="/login"
                    z-button
                    zType="default"
                    class="w-full font-display tracking-wider uppercase"
                  >
                    Go to Login
                  </a>
                </app-confirmation-state>
              </div>
            }
            @case ('error') {
              <div class="text-center">
                <app-confirmation-state
                  iconId="error-icon"
                  descriptionId="error-message"
                  icon="x"
                  title="Reset Failed"
                  [description]="error() ?? ''"
                  variant="error"
                >
                  <a
                    routerLink="/login"
                    z-button
                    zType="ghost"
                    class="w-full border border-border font-mono text-xs tracking-widest text-muted-foreground uppercase"
                  >
                    Back to Login
                  </a>
                </app-confirmation-state>
              </div>
            }
          }
        </div>
      </z-card>
    </div>
  `,
})
export class ConfirmPasswordResetComponent implements OnInit {
  private passwordService = inject(PasswordService);
  private route = inject(ActivatedRoute);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });

  readonly token = computed(() => this.queryParamMap().get('token'));
  readonly resetLinkError = computed(() => this.queryParamMap().get('error'));
  readonly state = signal<ConfirmState>('form');
  readonly error = signal<string | null>(null);
  readonly loading = signal(false);
  readonly submitted = signal(false);

  readonly resetModel = signal({password: '', passwordConfirm: ''});

  f = form(this.resetModel, (f) => {
    required(f.password);
    minLength(f.password, 8);
    maxLength(f.password, 72); // bcrypt limit
    required(f.passwordConfirm);
    maxLength(f.passwordConfirm, 72); // bcrypt limit
  });

  isFieldInvalid<T>(field: MaybeFieldTree<T>): boolean {
    return isSignalFormFieldInvalid(field, this.submitted());
  }

  hasError<T>(field: MaybeFieldTree<T>, errorKind: string): boolean {
    return signalFormFieldHasError(field, errorKind);
  }

  ngOnInit(): void {
    if (this.hasInvalidResetLink()) {
      this.error.set(INVALID_RESET_LINK_MESSAGE);
      this.state.set('error');
      return;
    }

    const token = this.token();
    if (!token) {
      this.error.set(MISSING_RESET_TOKEN_MESSAGE);
      this.state.set('error');
      return;
    }

    if (!this.isValidToken(token)) {
      this.error.set(INVALID_RESET_LINK_MESSAGE);
      this.state.set('error');
    }
  }

  private isValidToken(token: string): boolean {
    return RESET_TOKEN_PATTERN.test(token);
  }

  private hasInvalidResetLink(): boolean {
    if (this.resetLinkError() === 'INVALID_TOKEN') {
      return true;
    }

    const token = this.token();
    return token ? !this.isValidToken(token) : false;
  }

  readonly passwordsMismatch = computed(() => {
    const {password, passwordConfirm} = this.resetModel();
    return !!password && !!passwordConfirm && password !== passwordConfirm;
  });

  async onSubmit() {
    if (this.hasInvalidResetLink()) {
      this.error.set(INVALID_RESET_LINK_MESSAGE);
      this.state.set('error');
      return;
    }

    this.submitted.set(true);
    this.error.set(null);

    if (this.f().invalid()) {
      // Signal forms track touched state automatically via [formField] directive interactions
      // but we can force validation display via 'submitted' signal
      return;
    }

    if (this.passwordsMismatch()) {
      this.error.set('Passwords do not match');
      return;
    }

    const {password, passwordConfirm} = this.resetModel();

    this.loading.set(true);
    this.state.set('loading');

    try {
      const token = this.token();
      if (!token) {
        this.error.set(MISSING_RESET_TOKEN_MESSAGE);
        this.state.set('error');
        return;
      }

      if (!this.isValidToken(token)) {
        this.error.set(INVALID_RESET_LINK_MESSAGE);
        this.state.set('error');
        return;
      }

      await this.passwordService.confirmPasswordReset(
        token,
        password,
        passwordConfirm,
      );
      this.state.set('success');
    } catch (err) {
      this.error.set(
        err instanceof Error ? err.message : 'Password reset failed',
      );
      this.state.set('error');
    } finally {
      this.loading.set(false);
    }
  }
}
