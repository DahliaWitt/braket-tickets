/**
 * Custom domains of the hosted Convex deployments.
 *
 * Each pair mirrors the default hosts: `apiHostname` replaces
 * `<deployment>.convex.cloud` (WebSocket, functions, file storage URLs) and
 * `httpActionsHostname` replaces `<deployment>.convex.site` (Better Auth,
 * webhooks, public HTTP API, email links).
 *
 * The backend reads `apiHostname` to recognise production and staging once the
 * dashboard override points `CONVEX_CLOUD_URL` at it, and the frontend build
 * derives the HTTP-actions URL from it. Change a hostname here and deploy
 * before pointing an override at it. See docs/runbooks/convex-custom-domains.md.
 */
export const CONVEX_CUSTOM_DOMAINS = {
  production: {
    apiHostname: 'data.community.braket.gay',
    httpActionsHostname: 'api.community.braket.gay',
  },
  staging: {
    apiHostname: 'data.dev.community.braket.gay',
    httpActionsHostname: 'api.dev.community.braket.gay',
  },
} as const;
