import type {AuthConfig} from 'convex/server';

import {
  betterAuthSigningProvider,
  pairedIssuerProviders,
} from './lib/auth_issuers';

export default {
  providers: [
    betterAuthSigningProvider(),
    ...pairedIssuerProviders(process.env.CONVEX_SITE_URL),
  ],
} satisfies AuthConfig;
