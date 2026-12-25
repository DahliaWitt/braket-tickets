import {looksLikeProduction} from './environment';

export function isEmailPreviewMode(): boolean {
  return !looksLikeProduction();
}

export function hasConfiguredEmailDeliveryCredentials(): boolean {
  if (isEmailPreviewMode()) {
    return Boolean(process.env['SMTP_USER'] && process.env['SMTP_PASS']);
  }

  return Boolean(
    process.env['RESEND_API_KEY'] &&
    (process.env['EMAIL_FROM'] || process.env['SMTP_FROM']),
  );
}
