import {TestBed} from '@angular/core/testing';
import {PasswordService} from '@/core/services/password.service';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {CONVEX} from 'convex-angular';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {logger} from '@/utils/logger';
import {AUTH_CLIENT, type AuthClient} from './auth-client.token';
import {COMPROMISED_PASSWORD_MESSAGE} from '@shared/constants';
import {api} from '@convex/_generated/api';

const authClient = {
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  sendVerificationEmail: vi.fn(),
};

describe('PasswordService', () => {
  let service: PasswordService;
  let convexClientMock: MockConvexClient;

  beforeEach(() => {
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'verbose').mockImplementation(() => undefined);

    convexClientMock = createMockConvexClient();
    convexClientMock.action.mockResolvedValue(undefined);
    authClient.requestPasswordReset.mockResolvedValue({error: null});
    authClient.resetPassword.mockResolvedValue({error: null});
    authClient.sendVerificationEmail.mockResolvedValue({error: null});

    TestBed.configureTestingModule({
      providers: [
        PasswordService,
        {provide: CONVEX, useValue: convexClientMock},
        {provide: AUTH_CLIENT, useValue: authClient as unknown as AuthClient},
      ],
    });

    service = TestBed.inject(PasswordService);
  });

  describe('updatePassword', () => {
    it('changes the password through the longer-running V2 action', async () => {
      await service.updatePassword(
        'old-password',
        'new-password',
        'new-password',
      );

      expect(convexClientMock.action).toHaveBeenCalledWith(
        api.auth.public.changePasswordV2,
        {
          currentPassword: 'old-password',
          newPassword: 'new-password',
          revokeOtherSessions: true,
        },
      );
      expect(convexClientMock.mutation).not.toHaveBeenCalled();
    });

    it('does not replay a password change when the action response is lost', async () => {
      convexClientMock.action.mockRejectedValue(
        new Error('Function execution timed out'),
      );

      await expect(
        service.updatePassword('old-password', 'new-password', 'new-password'),
      ).rejects.toThrow('Function execution timed out');

      expect(convexClientMock.action).toHaveBeenCalledTimes(1);
    });

    it('maps raw invalid-password action failures to the user-facing current-password error', async () => {
      convexClientMock.action.mockRejectedValue(
        new Error('Invalid password provided'),
      );

      await expect(
        service.updatePassword('wrong', 'new-password', 'new-password'),
      ).rejects.toThrow('Current password is incorrect');
    });

    it('should throw when new passwords do not match', async () => {
      await expect(
        service.updatePassword('old', 'new1', 'new2'),
      ).rejects.toThrow('New passwords do not match');
    });
  });

  describe('requestPasswordReset', () => {
    it('should call authClient.requestPasswordReset with email and redirect', async () => {
      (
        authClient.requestPasswordReset as ReturnType<typeof vi.fn>
      ).mockResolvedValue({
        error: null,
      });

      await service.requestPasswordReset('user@example.com', '/events/abc');

      expect(authClient.requestPasswordReset).toHaveBeenCalledWith({
        email: 'user@example.com',
        redirectTo: `${window.location.origin}/confirm/password-reset?returnUrl=%2Fevents%2Fabc`,
      });
    });
  });

  describe('confirmPasswordReset', () => {
    it('should throw when passwords do not match', async () => {
      await expect(
        service.confirmPasswordReset('token', 'pass1', 'pass2'),
      ).rejects.toThrow('Passwords do not match');
    });

    it('should call authClient.resetPassword with token and new password', async () => {
      vi.mocked(authClient.resetPassword).mockResolvedValue({error: null});

      await service.confirmPasswordReset('token123', 'newpass', 'newpass');

      expect(authClient.resetPassword).toHaveBeenCalledWith({
        newPassword: 'newpass',
        token: 'token123',
      });
    });

    it('does not treat compromised-password errors as expired links', async () => {
      // The HIBP server message must win over the expired/invalid mapping
      // even if wording overlaps; code-based detection runs first.
      vi.mocked(authClient.resetPassword).mockResolvedValue({
        error: {
          status: 400,
          message: 'invalid: password compromised',
          code: 'PASSWORD_COMPROMISED',
        },
      });

      await expect(
        service.confirmPasswordReset(
          'token123',
          'breached-pass',
          'breached-pass',
        ),
      ).rejects.toThrow(COMPROMISED_PASSWORD_MESSAGE);
    });
  });

  it.each([
    {
      request: 'requestPasswordReset' as const,
      call: authClient.requestPasswordReset,
      run: () => service.requestPasswordReset('user@example.com'),
    },
    {
      request: 'confirmPasswordReset' as const,
      call: authClient.resetPassword,
      run: () => service.confirmPasswordReset('token', 'pass', 'pass'),
    },
    {
      request: 'requestVerificationEmail' as const,
      call: authClient.sendVerificationEmail,
      run: () => service.requestVerificationEmail('user@example.com'),
    },
  ])(
    '$request distinguishes rate limits from service interruptions',
    async ({call, run}) => {
      call
        .mockResolvedValueOnce({
          error: {status: 429, message: 'Too many requests.'},
        })
        .mockResolvedValueOnce({
          error: {status: 503, message: 'Service Unavailable'},
        })
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));

      await expect(run()).rejects.toThrow(/wait a minute/i);
      await expect(run()).rejects.toThrow(/service is not working/i);
      await expect(run()).rejects.toThrow(/service is not working/i);
    },
  );

  describe('requestVerificationEmail', () => {
    it('should call authClient.sendVerificationEmail', async () => {
      vi.mocked(authClient.sendVerificationEmail).mockResolvedValue({
        error: null,
      });

      await service.requestVerificationEmail('user@example.com', '/events/abc');

      // Must match the signup flow's callback so Better Auth's `/verify-email`
      // redirect lands on the verification-outcome page, not `/login` (where an
      // error redirect would be misrouted to the social sign-in error page).
      expect(authClient.sendVerificationEmail).toHaveBeenCalledWith({
        email: 'user@example.com',
        callbackURL: `${window.location.origin}/confirm/verification?returnUrl=%2Fevents%2Fabc`,
      });
    });
  });
});
