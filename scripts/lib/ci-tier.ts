/**
 * Two-step CI: ordinary pull requests to `develop` run reduced suites, and the
 * Mergify merge queue runs the full suites on the merged result before
 * anything lands. Every other run is full.
 */

export const MERGIFY_QUEUE_PREFIX = 'mergify/merge-queue/';

export interface CiEventContext {
  readonly eventName: string | undefined;
  readonly baseRef: string | undefined;
  readonly headRef: string | undefined;
}

/**
 * Returns why this run must use the full suites, or `null` for an ordinary
 * pull request to `develop`, which may run a reduced tier.
 */
export function fullSuiteReason(context: CiEventContext): string | null {
  if (context.eventName !== 'pull_request') {
    return `Event '${context.eventName ?? 'unknown'}' runs the full suite.`;
  }

  if (context.baseRef !== 'develop') {
    return `Pull request targeting '${context.baseRef ?? 'unknown'}' runs the full suite.`;
  }

  if (context.headRef?.startsWith(MERGIFY_QUEUE_PREFIX)) {
    return `Mergify merge-queue PR (${context.headRef}) runs the full suite.`;
  }

  return null;
}

/**
 * Playwright arguments for an E2E run narrowed by `E2E_GREP`, the `--grep`
 * pattern `scripts/run-affected-e2e.ts --check-only` prints for the reduced
 * PR tier. An empty pattern means the whole suite on every project.
 *
 * The reduced tier runs on Chromium, plus Mobile Chrome when the Playwright
 * config defines it (`CI` or `ALL_BROWSERS`, see `frontend/playwright.config.ts`).
 * WebKit and Mobile Safari wait for the merge queue.
 */
export function e2eTierPlaywrightArgs(
  grep: string | undefined,
  allBrowsers: boolean,
): string[] {
  if (grep === undefined || grep === '') {
    return [];
  }
  return [
    '--project=chromium',
    ...(allBrowsers ? ['--project=Mobile Chrome'] : []),
    '--grep',
    grep,
  ];
}
