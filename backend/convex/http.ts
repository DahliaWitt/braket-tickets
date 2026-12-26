import {httpRouter} from 'convex/server';
import {httpAction} from './_generated/server';
import {
  authComponent,
  createAuth,
  resolveAuthTrustedOrigins,
} from './lib/better_auth';
import {resend} from './lib/resend_component';
import {
  handleGetPublicCommunityBySlug,
  handleListPublicCommunities,
  handlePublicCommunitiesOptions,
} from './http/_impl/communities';
import {
  handleGetPublicEventPreview,
  handleListPublicEvents,
  handlePublicEventsOptions,
} from './http/_impl/events';
import {resolveHttpEnvironmentConfig} from './http/_impl/config';
import {handleHealthCheck} from './http/_impl/health';
import {createImageUploadHandlers} from './http/_impl/image_upload';
import {handlePublicImageGet} from './http/_impl/images';
import {createMarketingTrackingHandlers} from './http/_impl/marketing_tracking';
import {
  handleStripeConnectWebhook,
  handleStripeV2EventsWebhook,
  handleStripeWebhook,
} from './http/_impl/stripe';
import {createUnsubscribeHandlers} from './http/_impl/unsubscribe';

const http = httpRouter();
const httpConfig = resolveHttpEnvironmentConfig();
const marketingTrackingHandlers = createMarketingTrackingHandlers(httpConfig);
const imageUploadHandlers = createImageUploadHandlers(httpConfig);
const unsubscribeHandlers = createUnsubscribeHandlers(httpConfig);

// Register Better Auth HTTP routes lazily with explicit trustedOrigins so
// non-auth routes and CORS preflight never eagerly instantiate createAuth({}).
authComponent.registerRoutesLazy(http, createAuth, {
  trustedOrigins: () => resolveAuthTrustedOrigins(),
  cors: {
    allowedOrigins: httpConfig.allowedOrigins,
  },
});

http.route({
  path: '/api/health',
  method: 'GET',
  handler: httpAction(handleHealthCheck),
});

// Durable, public inline-email image route. Serves only confirmed uploads by
// storage id (see http/_impl/images.ts); unconfirmed/unknown ids return 404.
http.route({
  pathPrefix: '/api/images/',
  method: 'GET',
  handler: httpAction(handlePublicImageGet),
});

http.route({
  path: '/api/images',
  method: 'POST',
  handler: httpAction(imageUploadHandlers.handleImageUploadPost),
});

http.route({
  path: '/api/images',
  method: 'OPTIONS',
  handler: httpAction(imageUploadHandlers.handleImageUploadOptions),
});

http.route({
  path: '/api/events/upcoming',
  method: 'GET',
  handler: httpAction(handleListPublicEvents),
});

http.route({
  path: '/api/events/upcoming',
  method: 'OPTIONS',
  handler: httpAction(handlePublicEventsOptions),
});

// Exact path '/api/events/upcoming' above keeps precedence over this prefix
// route — Convex checks exactRoutes before prefixRoutes — same pattern as
// '/api/communities' + '/api/communities/'.
http.route({
  pathPrefix: '/api/events/',
  method: 'GET',
  handler: httpAction(handleGetPublicEventPreview),
});

http.route({
  pathPrefix: '/api/events/',
  method: 'OPTIONS',
  handler: httpAction(handlePublicEventsOptions),
});

http.route({
  path: '/api/communities',
  method: 'GET',
  handler: httpAction(handleListPublicCommunities),
});

http.route({
  pathPrefix: '/api/communities/',
  method: 'GET',
  handler: httpAction(handleGetPublicCommunityBySlug),
});

http.route({
  path: '/api/communities',
  method: 'OPTIONS',
  handler: httpAction(handlePublicCommunitiesOptions),
});

http.route({
  pathPrefix: '/api/communities/',
  method: 'OPTIONS',
  handler: httpAction(handlePublicCommunitiesOptions),
});

http.route({
  path: '/api/unsubscribe',
  method: 'GET',
  handler: httpAction(unsubscribeHandlers.handleUnsubscribeGet),
});

http.route({
  path: '/api/unsubscribe/one-click',
  method: 'GET',
  handler: httpAction(marketingTrackingHandlers.handleMarketingOneClickGet),
});

http.route({
  path: '/api/unsubscribe/one-click',
  method: 'POST',
  handler: httpAction(marketingTrackingHandlers.handleMarketingOneClickPost),
});

http.route({
  path: '/api/marketing/open',
  method: 'GET',
  handler: httpAction(marketingTrackingHandlers.handleMarketingOpenGet),
});

http.route({
  path: '/api/marketing/click',
  method: 'GET',
  handler: httpAction(marketingTrackingHandlers.handleMarketingClickGet),
});

// The Resend component invokes `onEmailEvent: handleEmailEvent` (wired in
// `lib/resend_component.ts`) for every event it processes, so we let the
// component drive the bridge to `emailDeliveryFailures` rather than re-invoking
// a duplicate mutation here. Both paths terminate at the same dedup'd record.
http.route({
  path: '/resend-webhook',
  method: 'POST',
  handler: httpAction(async (ctx, req) => {
    return await resend.handleResendEventWebhook(ctx, req);
  }),
});

http.route({
  path: '/api/unsubscribe-toggle',
  method: 'OPTIONS',
  handler: httpAction(unsubscribeHandlers.handleUnsubscribeToggleOptions),
});

http.route({
  path: '/api/unsubscribe-all',
  method: 'OPTIONS',
  handler: httpAction(unsubscribeHandlers.handleUnsubscribeAllOptions),
});

http.route({
  path: '/api/unsubscribe-preferences',
  method: 'GET',
  handler: httpAction(unsubscribeHandlers.handleUnsubscribePreferencesGet),
});

http.route({
  path: '/api/unsubscribe-toggle',
  method: 'POST',
  handler: httpAction(unsubscribeHandlers.handleUnsubscribeTogglePost),
});

http.route({
  path: '/api/unsubscribe-all',
  method: 'POST',
  handler: httpAction(unsubscribeHandlers.handleUnsubscribeAllPost),
});

// Platform account webhook — events on platform-owned objects
// (application_fee.*, platform-owned event orders).
http.route({
  path: '/stripe/webhook',
  method: 'POST',
  handler: httpAction(handleStripeWebhook),
});

// Connect webhook — v1 snapshot events for connected accounts
// (charges, payments, refunds, disputes, payouts, balance).
http.route({
  path: '/stripe/connect-webhook',
  method: 'POST',
  handler: httpAction(handleStripeConnectWebhook),
});

// Accounts V2 Event Destination — thin event notifications for account
// lifecycle (v2.core.account.updated, requirements, capability transitions).
http.route({
  path: '/stripe/v2-events',
  method: 'POST',
  handler: httpAction(handleStripeV2EventsWebhook),
});

export default http;
