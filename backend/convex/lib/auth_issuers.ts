import {getAuthConfigProvider} from '@convex-dev/better-auth/auth-config';
import type {AuthConfig} from 'convex/server';

import {CONVEX_CUSTOM_DOMAINS} from '../../../shared/convex-custom-domains';

type AuthProvider = AuthConfig['providers'][number];

/**
 * The provider Better Auth signs Convex tokens for. Its issuer is the current
 * `CONVEX_SITE_URL`. The Better Auth Convex plugin must receive only this
 * provider: it throws when it sees more than one with applicationID "convex".
 */
export function betterAuthSigningProvider(): ReturnType<
  typeof getAuthConfigProvider
> {
  return getAuthConfigProvider();
}

/**
 * Providers that accept tokens from the deployment's other HTTP-actions host.
 *
 * Better Auth stamps tokens with the runtime `CONVEX_SITE_URL`, while Convex
 * only reads auth.config.ts at `convex deploy`. Accepting both the default
 * `.convex.site` issuer and the custom-domain issuer means changing the
 * `CONVEX_SITE_URL` override (or clearing it on rollback) never rejects a
 * token. Both hosts serve the same deployment, so they share one JWKS.
 */
export function pairedIssuerProviders(
  siteUrl: string | undefined,
): AuthProvider[] {
  let hostname: string;
  try {
    hostname = new URL(siteUrl ?? '').hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return [];
  }

  const hosts = Object.values(CONVEX_CUSTOM_DOMAINS).find(
    (domain) =>
      domain.httpActionsHostname === hostname ||
      domain.defaultHttpActionsHostname === hostname,
  );
  if (hosts === undefined) {
    return [];
  }

  const otherHostname =
    hostname === hosts.httpActionsHostname
      ? hosts.defaultHttpActionsHostname
      : hosts.httpActionsHostname;
  const issuer = `https://${otherHostname}`;
  return [
    {
      type: 'customJwt',
      applicationID: 'convex',
      algorithm: 'RS256',
      issuer,
      jwks: `${issuer}/api/auth/convex/jwks`,
    },
  ];
}
