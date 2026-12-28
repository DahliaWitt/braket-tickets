import {Injectable, inject} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {logger} from '@/utils/logger';
import {
  authRequestError,
  isCompromisedPasswordError,
  throwAuthRequestError,
} from '@/core/utils/auth-error-codes';
import {COMPROMISED_PASSWORD_MESSAGE} from '@shared/constants';
import {AUTH_CLIENT} from './auth-client.token';
import {buildAuthCallbackUrl} from './auth-navigation';
import {BrowserPlatformService} from './browser-platform.service';

/**
 * Handles password reset, change, and email verification requests.
 * Pure Better Auth / Convex calls with no session state dependencies.
 *
 * Note: `confirmVerification` lives in AuthService because it writes
 * to the private session signal and calls `notifyConvexAuthChanged()`.
 */
@Injectable({
  providedIn: 'root',
})
export class PasswordService {
  private convex = injectConvex();
  private readonly authClient = inject(AUTH_CLIENT);
  private readonly browser = inject(BrowserPlatformService);

  /**
   * Sends a password reset email to the specified address.
   * Server returns success even for non-existent emails to prevent enumeration.
   */
  async requestPasswordReset(email: string, returnUrl?: string): Promise<void> {
    const {error} = await this.authClient
      .requestPasswordReset({
        email,
        redirectTo: buildAuthCallbackUrl(
          '/confirm/password-reset',
          {returnUrl},
          this.browser.absoluteUrl('/'),
        ),
      })
      .catch(throwAuthRequestError);

    if (error) {
      logger.error('Password reset request failed:', error);
      throw authRequestError(
        error,
        error.message || 'Failed to send password reset email',
      );
    }

    logger.info('Password reset email requested for:', email);
  }

  /**
   * Completes password reset using the token from the reset email.
   *
   * @param _emailArg - Unused; kept for API compatibility
   */
  async confirmPasswordReset(
    token: string,
    password: string,
    confirmPassword: string,
    _emailArg?: string,
  ): Promise<void> {
    if (password !== confirmPassword) {
      throw new Error('Passwords do not match');
    }

    const {error} = await this.authClient
      .resetPassword({newPassword: password, token})
      .catch(throwAuthRequestError);

    if (error) {
      if (isCompromisedPasswordError(error)) {
        // Expected, user-recoverable rejection — not an error-level event.
        throw new Error(COMPROMISED_PASSWORD_MESSAGE, {cause: error});
      }
      logger.error('Password reset confirmation failed:', error);
      const message = error.message || '';
      if (
        message.toLowerCase().includes('expired') ||
        message.toLowerCase().includes('invalid')
      ) {
        throw authRequestError(
          error,
          'Password reset link has expired. Please request a new one.',
        );
      }
      throw authRequestError(error, message || 'Failed to reset password');
    }

    logger.info('Password reset completed successfully');
  }

  /**
   * Changes password for the currently authenticated user.
   * Calls a Convex action which wraps the Better Auth changePassword API.
   * Direct client calls don't work with the cross-domain auth setup.
   */
  async updatePassword(
    oldPassword: string,
    newPassword: string,
    confirmPassword: string,
  ): Promise<void> {
    if (newPassword !== confirmPassword) {
      throw new Error('New passwords do not match');
    }

    try {
      await this.convex.action(api.auth.public.changePasswordV2, {
        currentPassword: oldPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      logger.info('Password updated successfully');
    } catch (err) {
      logger.error('Password update failed:', err);
      const message = err instanceof Error ? err.message : String(err);
      if (
        message.toLowerCase().includes('incorrect') ||
        message.toLowerCase().includes('wrong')
      ) {
        throw new Error('Current password is incorrect', {cause: err});
      }
      if (
        message.toLowerCase().includes('invalid') &&
        message.toLowerCase().includes('password')
      ) {
        throw new Error('Current password is incorrect', {cause: err});
      }
      throw new Error(message || 'Failed to update password', {cause: err});
    }
  }

  /**
   * Requests a new verification email for an unverified account.
   *
   * The callback targets `/confirm/verification` (matching the signup flow in
   * AuthService.signup) so that Better Auth's `/verify-email` redirect lands on
   * the page built to explain verification outcomes. Using `/login` here caused
   * expired/invalid-token redirects (`/login?error=TOKEN_EXPIRED`) to be
   * misclassified as OAuth callbacks and forwarded to the social sign-in error
   * page, which shows the wrong error context.
   */
  async requestVerificationEmail(
    email: string,
    returnUrl?: string,
  ): Promise<void> {
    const {error} = await this.authClient
      .sendVerificationEmail({
        email,
        callbackURL: buildAuthCallbackUrl(
          '/confirm/verification',
          {returnUrl},
          this.browser.absoluteUrl('/'),
        ),
      })
      .catch(throwAuthRequestError);

    if (error) {
      logger.error('Verification email request failed:', error);
      throw authRequestError(
        error,
        error.message || 'Failed to send verification email',
      );
    }

    logger.info('Verification email requested for:', email);
  }
}
