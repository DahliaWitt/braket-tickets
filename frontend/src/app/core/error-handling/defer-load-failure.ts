import {environment} from '../../../environments/environment';
import {captureSentryMessage} from '../services/sentry-loader';
import {logger} from '@/utils/logger';

/** Sentry groups every failed `@defer` load under this one message. */
export const DEFER_LOAD_FAILURE_MESSAGE = 'Deferred chunk failed to load';

const reportedBlocks = new Set<string>();

/**
 * Reports a `@defer` block whose chunk failed to load. An `@error` branch
 * stops Angular from raising NG0750, but Angular then drops the failure
 * silently, so this is the only signal that users are missing a feature.
 * Reports each block once per page load: Angular never retries a failed
 * block, so later renders of its `@error` branch carry no new information.
 */
export function reportDeferLoadFailure(block: string): void {
  if (reportedBlocks.has(block)) return;
  reportedBlocks.add(block);
  logger.warn(`[defer] the ${block} chunk failed to load`);
  void captureSentryMessage(
    DEFER_LOAD_FAILURE_MESSAGE,
    {level: 'warning', tags: {defer_block: block}},
    environment,
  );
}
