/**
 * Returns the git ref to diff against for local validation scripts.
 *
 * Priority:
 * 1. Explicit --base CLI arg (passed by caller)
 * 2. VALIDATE_BASE_SHA env var (set by pre-push hook from the remote ref)
 * 3. 'origin/develop' as default base (so pushed feature branches still diff
 *    against develop rather than their own pushed upstream tip)
 */
export function resolveValidationBaseRef(explicitBase?: string): string {
  if (explicitBase) return explicitBase;

  const envBase = process.env['VALIDATE_BASE_SHA']?.trim();
  if (envBase) return envBase;

  return 'origin/develop';
}
