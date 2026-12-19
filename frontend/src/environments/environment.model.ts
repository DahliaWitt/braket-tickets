export interface BuildEnvironment {
  commitHash: string;
  branch: string;
  timestamp: string;
}

export interface StripeEnvironment {
  publishableKey: string;
  mockPayments: boolean;
}

export interface AppEnvironment {
  production: boolean;
  convexUrl: string;
  convexSiteUrl: string;
  isE2E: boolean;
  build: BuildEnvironment;
  stripe: StripeEnvironment;
  sentryDsn: string;
  sentryEnvironment: string;
  /**
   * Sentry release name: the full git SHA of the deployed commit, set by the
   * deploy workflows through SENTRY_RELEASE. Absent in local, test, and e2e
   * builds so their events carry no release.
   */
  sentryRelease?: string;
  enableSentry: boolean;
  enableSentryReplay: boolean;
  sentryReplaySessionSampleRate: number;
  sentryReplayOnErrorSampleRate: number;
}
