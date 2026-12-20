/**
 * Hosts of the hosted Convex deployments: the default Convex hosts and the
 * custom domains that replace them.
 *
 * `apiHostname` replaces `defaultApiHostname` (`<deployment>.convex.cloud`:
 * WebSocket, functions, file storage URLs). `httpActionsHostname` replaces
 * `defaultHttpActionsHostname` (`<deployment>.convex.site`: Better Auth,
 * webhooks, public HTTP API, email links). Both stay served after a cutover.
 *
 * The backend reads these to recognise production and staging and to accept
 * auth tokens from either issuer; the frontend build derives the HTTP-actions
 * URL from them. Change a hostname here and deploy before pointing a dashboard
 * override at it. See docs/runbooks/convex-custom-domains.md.
 */
export const CONVEX_CUSTOM_DOMAINS = {
  production: {
    defaultApiHostname: 'modest-impala-722.convex.cloud',
    defaultHttpActionsHostname: 'modest-impala-722.convex.site',
    apiHostname: 'data.community.braket.gay',
    httpActionsHostname: 'api.community.braket.gay',
  },
  staging: {
    defaultApiHostname: 'bright-swordfish-194.convex.cloud',
    defaultHttpActionsHostname: 'bright-swordfish-194.convex.site',
    apiHostname: 'data.dev.community.braket.gay',
    httpActionsHostname: 'api.dev.community.braket.gay',
  },
} as const;
