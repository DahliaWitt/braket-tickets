export function sanitizeInternalReturnUrl(
  returnUrl: string | null | undefined,
  fallback = '/',
): string {
  if (!returnUrl) {
    return fallback;
  }

  // Browsers read `\` as `/` and drop tabs and newlines, so `/\evil.com` and
  // `/<tab>/evil.com` both lead to evil.com.
  if (
    !returnUrl.startsWith('/') ||
    returnUrl.startsWith('//') ||
    /[\\\t\r\n]/.test(returnUrl)
  ) {
    return fallback;
  }

  return returnUrl;
}

export function buildAuthCallbackUrl(
  path:
    | '/confirm/password-reset'
    | '/confirm/social-signin'
    | '/confirm/social-link'
    | '/confirm/verification',
  queryParams: Record<string, string | undefined> = {},
  origin: string,
): string {
  const callbackUrl = new URL(path, origin);
  for (const [key, value] of Object.entries(queryParams)) {
    if (value) {
      callbackUrl.searchParams.set(key, value);
    }
  }
  return callbackUrl.toString();
}
