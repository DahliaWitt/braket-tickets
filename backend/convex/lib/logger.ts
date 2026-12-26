/**
 * Structured logger for Convex backend with PII scrubbing.
 *
 * Server-side equivalent of frontend/src/app/utils/logger.ts.
 * Convex shows these console logs in the dashboard and streams them to
 * Axiom on staging and production. Sentry receives uncaught exceptions.
 *
 * Usage:
 *   import { logger } from './lib/logger';
 *   logger.info('payments', 'Processing purchase', { orderId });
 *   logger.error('stripe', 'Webhook failed', error);
 */

import {sanitize} from '@shared/log-sanitizer';

export {sanitize} from '@shared/log-sanitizer';

function sanitizeArgs(args: unknown[]): unknown[] {
  return args.map((a) => sanitize(a));
}

function buildPrefix(level: string, module: string): string {
  return `[${level}][${module}]`;
}

export const logger = {
  debug(module: string, message: string, ...args: unknown[]) {
    console.log(
      `${buildPrefix('DEBUG', module)} ${sanitize(message)}`,
      ...sanitizeArgs(args),
    );
  },

  info(module: string, message: string, ...args: unknown[]) {
    console.info(
      `${buildPrefix('INFO', module)} ${sanitize(message)}`,
      ...sanitizeArgs(args),
    );
  },

  warn(module: string, message: string, ...args: unknown[]) {
    console.warn(
      `${buildPrefix('WARN', module)} ${sanitize(message)}`,
      ...sanitizeArgs(args),
    );
  },

  error(module: string, message: string, ...args: unknown[]) {
    console.error(
      `${buildPrefix('ERROR', module)} ${sanitize(message)}`,
      ...sanitizeArgs(args),
    );
  },
};
