import {execFileSync} from 'node:child_process';

import {CONVEX_CUSTOM_DOMAINS} from '../../shared/convex-custom-domains';
import {HELP_CENTER_ENABLED} from '../src/app/features/help/help-center.config';
import type {AppEnvironment} from '../src/environments/environment.model';

export type FrontendRuntimeMode =
  'development' | 'preview' | 'production' | 'test' | 'e2e';

const DEFAULT_LOCAL_CONVEX_URL = 'http://127.0.0.1:3210';
const DEFAULT_LOCAL_CONVEX_SITE_URL = 'http://127.0.0.1:3211';
const DEFAULT_BUILD_TIMESTAMP = 'local';
const PROD_API_HOSTNAMES: ReadonlySet<string> = new Set([
  CONVEX_CUSTOM_DOMAINS.production.apiHostname,
  CONVEX_CUSTOM_DOMAINS.production.defaultApiHostname,
]);
const PROD_HTTP_ACTIONS_HOSTNAMES: ReadonlySet<string> = new Set([
  CONVEX_CUSTOM_DOMAINS.production.httpActionsHostname,
  CONVEX_CUSTOM_DOMAINS.production.defaultHttpActionsHostname,
]);

function getEnv(env: NodeJS.ProcessEnv, key: string, fallback = ''): string {
  const value = env[key];
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function hasEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  const value = env[key];
  return typeof value === 'string' && value !== '';
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Hostname without the trailing DNS dot, so `host.` matches `host`. */
function hostnameOf(value: string): string {
  return parseUrl(value)?.hostname.replace(/\.$/, '') ?? '';
}

function resolveConvexSiteUrl(
  env: NodeJS.ProcessEnv,
  convexUrl: string,
): string {
  const url = parseUrl(convexUrl);
  if (url === null) {
    throw new Error('[runtime-config] Invalid CONVEX_URL.');
  }
  // The build ships CONVEX_URL to every browser, so credentials in it would
  // be public. Error messages name the host only for the same reason.
  if (url.username || url.password) {
    throw new Error(
      '[runtime-config] CONVEX_URL must not contain credentials.',
    );
  }

  if (hasEnv(env, 'CONVEX_SITE_URL')) {
    return getEnv(env, 'CONVEX_SITE_URL');
  }

  if (url.host === '127.0.0.1:3210') {
    return DEFAULT_LOCAL_CONVEX_SITE_URL;
  }

  const hostname = hostnameOf(convexUrl);
  if (hostname.endsWith('.convex.cloud')) {
    url.hostname = hostname.replace(/\.convex\.cloud$/, '.convex.site');
    return url.origin;
  }

  const customDomain = Object.values(CONVEX_CUSTOM_DOMAINS).find(
    (domain) => domain.apiHostname === hostname,
  );
  if (customDomain !== undefined) {
    return `${url.protocol}//${customDomain.httpActionsHostname}`;
  }

  // A remote host with no known pairing has no derivable HTTP-actions host.
  // Returning the API URL would ship a build whose auth calls hit the wrong
  // host, so fail the build instead.
  if (url.protocol === 'https:') {
    throw new Error(
      `[runtime-config] Cannot derive the Convex HTTP-actions URL from host ${hostname}. Set CONVEX_SITE_URL.`,
    );
  }

  return convexUrl;
}

function assertNotProd(
  convexUrl: string,
  context: string,
  env: NodeJS.ProcessEnv,
): void {
  const prodConvexUrl = getEnv(env, 'PROD_CONVEX_URL');
  const isProdHost = PROD_API_HOSTNAMES.has(hostnameOf(convexUrl));

  if (!isProdHost && (prodConvexUrl === '' || convexUrl !== prodConvexUrl)) {
    return;
  }

  throw new Error(
    `[runtime-config] SAFETY ABORT: ${context} resolved to the production Convex URL (${convexUrl}).`,
  );
}

function assertSiteNotProd(convexSiteUrl: string, context: string): void {
  if (!PROD_HTTP_ACTIONS_HOSTNAMES.has(hostnameOf(convexSiteUrl))) {
    return;
  }

  throw new Error(
    `[runtime-config] SAFETY ABORT: ${context} resolved to the production Convex HTTP-actions URL (${convexSiteUrl}).`,
  );
}

function getGitInfo(env: NodeJS.ProcessEnv): {
  commitHash: string;
  branch: string;
} {
  const commitHashFromEnv = getEnv(env, 'GITHUB_SHA');
  const branchFromEnv = getEnv(env, 'GITHUB_REF_NAME');

  if (commitHashFromEnv !== '' || branchFromEnv !== '') {
    return {
      commitHash: (commitHashFromEnv || 'unknown').slice(0, 7),
      branch: branchFromEnv || 'unknown',
    };
  }

  try {
    const commitHash = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf-8',
      env,
    })
      .trim()
      .slice(0, 7);
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf-8',
      env,
    }).trim();

    return {commitHash, branch};
  } catch {
    return {commitHash: 'unknown', branch: 'unknown'};
  }
}

function getBuildMeta(env: NodeJS.ProcessEnv): AppEnvironment['build'] {
  const gitInfo = getGitInfo(env);

  return {
    commitHash: gitInfo.commitHash,
    branch: gitInfo.branch,
    timestamp: getEnv(env, 'BUILD_TIMESTAMP', DEFAULT_BUILD_TIMESTAMP),
  };
}

/**
 * Reads SENTRY_RELEASE for the deployed builds (preview and production). The
 * deploy workflows set it to the deployed commit's full SHA. Returns an empty
 * object when unset so the runtime config has no `sentryRelease` key at all.
 */
function getSentryRelease(
  env: NodeJS.ProcessEnv,
): Pick<AppEnvironment, 'sentryRelease'> {
  const release = getEnv(env, 'SENTRY_RELEASE').trim();
  return release === '' ? {} : {sentryRelease: release};
}

export function createFrontendRuntimeConfig(
  mode: FrontendRuntimeMode,
  env: NodeJS.ProcessEnv = process.env,
): AppEnvironment {
  const build = getBuildMeta(env);
  const prodConvexUrl = getEnv(env, 'PROD_CONVEX_URL');

  switch (mode) {
    case 'development': {
      const convexUrl = getEnv(env, 'CONVEX_URL', DEFAULT_LOCAL_CONVEX_URL);
      if (hasEnv(env, 'CONVEX_URL')) {
        assertNotProd(convexUrl, 'development CONVEX_URL', env);
      }
      const convexSiteUrl = resolveConvexSiteUrl(env, convexUrl);
      assertSiteNotProd(convexSiteUrl, 'development CONVEX_SITE_URL');

      return {
        production: false,
        convexUrl,
        convexSiteUrl,
        isE2E: false,
        build,
        stripe: {
          publishableKey: getEnv(env, 'STRIPE_PUBLISHABLE_KEY'),
          mockPayments: false,
        },
        sentryDsn: getEnv(env, 'SENTRY_DSN'),
        sentryEnvironment: 'development',
        enableSentry: false,
        enableSentryReplay: false,
        sentryReplaySessionSampleRate: 0,
        sentryReplayOnErrorSampleRate: 0,
      };
    }
    case 'preview': {
      const convexUrl = getEnv(env, 'CONVEX_URL', DEFAULT_LOCAL_CONVEX_URL);
      if (hasEnv(env, 'CONVEX_URL')) {
        assertNotProd(convexUrl, 'preview CONVEX_URL', env);
      }
      const convexSiteUrl = resolveConvexSiteUrl(env, convexUrl);
      assertSiteNotProd(convexSiteUrl, 'preview CONVEX_SITE_URL');

      const sentryDsn = getEnv(env, 'SENTRY_DSN');

      return {
        production: true,
        convexUrl,
        convexSiteUrl,
        isE2E: false,
        build,
        stripe: {
          publishableKey: getEnv(env, 'STRIPE_PUBLISHABLE_KEY'),
          mockPayments: false,
        },
        sentryDsn,
        sentryEnvironment: 'preview',
        ...getSentryRelease(env),
        enableSentry: sentryDsn !== '',
        enableSentryReplay: sentryDsn !== '',
        sentryReplaySessionSampleRate: sentryDsn !== '' ? 0.05 : 0,
        sentryReplayOnErrorSampleRate: sentryDsn !== '' ? 1 : 0,
      };
    }
    case 'production': {
      const convexUrl = getEnv(env, 'CONVEX_URL', prodConvexUrl);
      const sentryDsn = getEnv(env, 'SENTRY_DSN');

      return {
        production: true,
        convexUrl,
        convexSiteUrl: resolveConvexSiteUrl(env, convexUrl),
        isE2E: false,
        build,
        stripe: {
          publishableKey: getEnv(env, 'STRIPE_PUBLISHABLE_KEY'),
          mockPayments: false,
        },
        sentryDsn,
        sentryEnvironment: 'production',
        ...getSentryRelease(env),
        enableSentry: sentryDsn !== '',
        enableSentryReplay: sentryDsn !== '',
        sentryReplaySessionSampleRate: sentryDsn !== '' ? 0.05 : 0,
        sentryReplayOnErrorSampleRate: sentryDsn !== '' ? 1 : 0,
      };
    }
    case 'test': {
      const convexUrl = getEnv(env, 'CONVEX_URL', DEFAULT_LOCAL_CONVEX_URL);
      if (hasEnv(env, 'CONVEX_URL')) {
        assertNotProd(convexUrl, 'test CONVEX_URL', env);
      }
      const convexSiteUrl = resolveConvexSiteUrl(env, convexUrl);
      assertSiteNotProd(convexSiteUrl, 'test CONVEX_SITE_URL');

      return {
        production: true,
        convexUrl,
        convexSiteUrl,
        isE2E: false,
        build,
        stripe: {
          publishableKey: getEnv(env, 'STRIPE_PUBLISHABLE_KEY'),
          mockPayments: false,
        },
        sentryDsn: getEnv(env, 'SENTRY_DSN'),
        sentryEnvironment: 'test',
        enableSentry: false,
        enableSentryReplay: false,
        sentryReplaySessionSampleRate: 0,
        sentryReplayOnErrorSampleRate: 0,
      };
    }
    case 'e2e': {
      const convexUrl = getEnv(env, 'CONVEX_URL', DEFAULT_LOCAL_CONVEX_URL);
      if (hasEnv(env, 'CONVEX_URL')) {
        assertNotProd(convexUrl, 'e2e CONVEX_URL', env);
      }
      const convexSiteUrl = getEnv(
        env,
        'CONVEX_SITE_URL',
        DEFAULT_LOCAL_CONVEX_SITE_URL,
      );
      assertSiteNotProd(convexSiteUrl, 'e2e CONVEX_SITE_URL');

      return {
        production: false,
        convexUrl,
        convexSiteUrl,
        isE2E: true,
        build: {
          ...build,
          timestamp: getEnv(env, 'BUILD_TIMESTAMP', 'e2e'),
        },
        stripe: {
          publishableKey: getEnv(env, 'STRIPE_PUBLISHABLE_KEY', 'pk_test_mock'),
          mockPayments: true,
        },
        sentryDsn: getEnv(env, 'SENTRY_DSN'),
        sentryEnvironment: 'e2e',
        enableSentry: false,
        enableSentryReplay: false,
        sentryReplaySessionSampleRate: 0,
        sentryReplayOnErrorSampleRate: 0,
      };
    }
  }
}

export function createAngularDefineArgs(
  mode: FrontendRuntimeMode,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return [
    '--define',
    `__BRAKET_RUNTIME__=${JSON.stringify(createFrontendRuntimeConfig(mode, env))}`,
    '--define',
    `__HELP_CENTER_ENABLED__=${JSON.stringify(HELP_CENTER_ENABLED)}`,
  ];
}

export function createVitestDefine(
  mode: FrontendRuntimeMode,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return {
    __BRAKET_RUNTIME__: JSON.stringify(createFrontendRuntimeConfig(mode, env)),
    __HELP_CENTER_ENABLED__: JSON.stringify(HELP_CENTER_ENABLED),
  };
}
