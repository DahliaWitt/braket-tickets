// The parts of the Sentry SDK that sentry-loader.ts uses. A dynamic import of
// '@sentry/angular' itself keeps every export, including the replay and
// feedback code that lazyLoadIntegration fetches from Sentry's CDN on demand.
export {
  addIntegration,
  browserTracingIntegration,
  captureMessage,
  createErrorHandler,
  getFeedback,
  init,
  lazyLoadIntegration,
  TraceService,
} from '@sentry/angular';
