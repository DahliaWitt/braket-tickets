/**
 * Migration: Custom Email Templates
 *
 * Sets branded email templates matching the Braket design system.
 */

import {resolveSiteUrl} from '../lib/site_url';
import {EVENT_DATE_TIME_ZONE, formatEventDateTime} from '../lib/timezone';
import {escapeHtml} from '../lib/email/escape_html';
import {formatEmailUsdCents} from '../lib/email/format_usd';

// Base styles for email-safe CSS (inline everything)
const baseStyles = {
  bgDark: '#0D0A0C',
  bgCard: '#1B171B',
  textLight: '#FAFAFA',
  textMuted: '#B7AFBA',
  textDim: '#928A96',
  accentPink: '#F42A7E',
  accentViolet: '#F42A7E',
  border: '#332A33',
};

const vettingSubmissionTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: EVENT_DATE_TIME_ZONE,
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function formatVettingSubmissionTime(submittedAt: number): string {
  return vettingSubmissionTimeFormatter.format(new Date(submittedAt));
}

/**
 * Generates the complete HTML email template wrapper
 */
function wrapEmail(
  content: string,
  preheader = '',
  options?: {includeLegacyFooter?: boolean},
): string {
  const APP_NAME = 'Braket Tickets';
  // Use the accent-colored mark, not the white one. Gmail (iOS/Android) dark mode
  // inverts the dark email background to light but never recolors images, so a white
  // logo vanishes on the flipped-light background. Gmail ignores prefers-color-scheme,
  // so a media-query logo swap cannot target it; the purple mark keeps contrast on both.
  const logoSrc = `${resolveSiteUrl()}/braket_purple.png`;
  const safePreheader = escapeHtml(preheader).replaceAll('—', '&mdash;');
  const includeLegacyFooter = options?.includeLegacyFooter ?? true;
  const footerHtml = includeLegacyFooter
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="max-width: 560px;">
                  <tr>
                      <td align="center" style="padding-top: 32px;">
                          <p style="margin: 0; font-size: 12px; line-height: 1.6; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">
                              ${APP_NAME}
                          </p>
                          <p style="margin: 8px 0 0 0; font-size: 12px; line-height: 1.5; color: ${baseStyles.textDim};">
                              You got this because you have an account with us. If it looks weird, you can ignore it.
                          </p>
                      </td>
                  </tr>
              </table>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>${APP_NAME}</title>
  <!--[if mso]>
  <noscript>
      <xml>
          <o:OfficeDocumentSettings>
              <o:PixelsPerInch>96</o:PixelsPerInch>
          </o:OfficeDocumentSettings>
      </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
      body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
      table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
      img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
      body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
      a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }
      @media only screen and (max-width: 600px) {
          .email-container { width: 100% !important; }
          .mobile-padding { padding: 20px !important; }
      }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: ${baseStyles.bgDark}; font-family: 'Uncut Sans', system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  ${safePreheader ? `<div style="display: none; max-height: 0; overflow: hidden;">${safePreheader}</div>` : ''}
  
  <!-- Email Container -->
  <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="background-color: ${baseStyles.bgDark};">
      <tr>
          <td align="center" style="padding: 40px 20px;" class="mobile-padding">
              
              <!-- Logo Header -->
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="max-width: 560px;">
                  <tr>
                      <td align="center" style="padding-bottom: 32px;">
                          <img src="${logoSrc}" alt="${APP_NAME}" width="64" height="64" style="display: block; margin: 0 auto 16px auto;"/>
                      </td>
                  </tr>
              </table>
              
              <!-- Content Card -->
              <table role="presentation" class="email-container" cellspacing="0" cellpadding="0" border="0" width="100%" style="max-width: 560px; background-color: ${baseStyles.bgCard}; border-radius: 4px; border: 1px solid ${baseStyles.border};">
                  <tr>
                      <td style="padding: 40px 32px;" class="mobile-padding">
                          ${content}
                      </td>
                  </tr>
              </table>
              
              <!-- Footer -->
              ${footerHtml}
              
          </td>
      </tr>
  </table>
</body>
</html>`;
}

/**
 * Generates a styled CTA button
 */
function ctaButton(href: string, text: string): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
      <tr>
          <td align="center" style="padding: 24px 0;">
              <a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="display: inline-block; padding: 16px 40px; background-color: ${baseStyles.accentPink}; color: ${baseStyles.bgDark}; text-decoration: none; border-radius: 4px; font-weight: 800; font-size: 15px; letter-spacing: 0.08em; text-transform: uppercase; font-family: 'Space Mono', 'Courier New', monospace;">
                  ${text}
              </a>
          </td>
      </tr>
  </table>`;
}

function loginSignupUrl(siteUrl: string, returnUrl?: string): string {
  const url = new URL('/login', siteUrl);
  url.searchParams.set('signup', 'true');
  if (returnUrl) {
    url.searchParams.set('returnUrl', returnUrl);
  }
  return url.toString();
}

function communityEventsUrl(siteUrl: string, communityParam?: string): string {
  if (!communityParam) {
    return `${siteUrl}/events`;
  }
  return `${siteUrl}/events?community=${encodeURIComponent(communityParam)}`;
}

function communityAdminEventUrl(
  siteUrl: string,
  eventId: string,
  communityParam: string,
): string {
  return `${siteUrl}/community-admin/events/${encodeURIComponent(eventId)}/manage?community=${encodeURIComponent(communityParam)}`;
}

function buildCodeOfConductEmailBlock(community?: {
  slug?: string;
  hasCodeOfConduct?: boolean;
}): string {
  if (!community?.hasCodeOfConduct || !community.slug) return '';
  const siteUrl = resolveSiteUrl();
  const cocUrl = `${siteUrl}/c/${encodeURIComponent(community.slug)}`;
  return `
      <div style="margin: 24px 0 0 0; padding: 16px 0 0 0; border-top: 1px solid ${baseStyles.border};">
          <p style="margin: 0; font-size: 12px; line-height: 1.6; color: ${baseStyles.textDim};">
              please review the community's
              <a href="${escapeHtml(cocUrl)}" target="_blank" rel="noopener" style="color: ${baseStyles.accentViolet}; text-decoration: underline;">code of conduct</a>
              before the event~ respect the space and each other.
          </p>
      </div>
  `;
}

export function verificationTemplate(
  url: string,
  _token = '',
): {subject: string; html: string; text: string} {
  // URL is expected to be the full verification link.
  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Almost done :3
      </h2>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          One quick check so we know this inbox is yours.
      </p>
      ${ctaButton(url, 'Yep, This Is My Email')}
      <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 1.6; color: ${baseStyles.textDim};">
          If you didn't make an account, you can ignore this.
      </p>
  `;

  return {
    subject: 'Verify your email',
    text: `Almost done :3\n\nOne quick check so we know this inbox is yours: ${url}\n\nIf you didn't make an account, you can ignore this.`,
    html: wrapEmail(content, 'One quick check so we know this inbox is yours.'),
  };
}

export function passwordResetTemplate(url: string): {
  subject: string;
  text: string;
  html: string;
} {
  const APP_NAME = 'Braket Tickets';
  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Password reset time
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          No worries, it happens.
      </p>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Passwords wander off sometimes~ this link lets you make a new one and get back in.
      </p>
      ${ctaButton(url, 'Make New Password')}
      <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 1.6; color: ${baseStyles.textDim};">
          If you didn't ask for this, don't click the link. Your password won't change unless you use it.
      </p>
  `;

  return {
    subject: `Password reset link for ${APP_NAME}`,
    text: `Password reset time\n\nNo worries, it happens.\n\nPasswords wander off sometimes~ this link lets you make a new one and get back in: ${url}\n\nIf you didn't ask for this, don't click the link. Your password won't change unless you use it.`,
    html: wrapEmail(content, 'Password reset link for Braket Tickets'),
  };
}

export function emailChangeConfirmationTemplate(
  newEmail: string,
  confirmUrl: string,
): {subject: string; html: string} {
  const APP_NAME = 'Braket Tickets';
  const safeNewEmail = escapeHtml(newEmail);

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Confirm this email change
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          We got a request to change your account email to <strong>${safeNewEmail}</strong>.
      </p>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          If this was you, confirm it below, then check the new inbox.
      </p>
      ${ctaButton(confirmUrl, 'Yep, That Was Me')}
      <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 1.6; color: ${baseStyles.textDim};">
          If this wasn't you, don't click the button. Reset your password when you have a minute.
      </p>
  `;

  return {
    subject: `Confirm your ${APP_NAME} email change`,
    html: wrapEmail(
      content,
      'Confirm this email change from your current inbox',
    ),
  };
}

export function purchasedTicketTemplate(
  event: {title: string; date: string; endDate?: string; location?: string},
  buyerName: string,
  qrCodeSource: string,
  isGuest = false,
  community?: {slug?: string; hasCodeOfConduct?: boolean},
  /** What was bought. Absent for guest-list tickets, which have no order. */
  order?: {ticketName: string; quantity: number; amountCents: number},
): {subject: string; html: string} {
  const dateStr = formatEventDateTime(event);
  const orderLine = order
    ? [
        order.quantity > 1
          ? `${order.quantity} × ${order.ticketName}`
          : order.ticketName,
        order.amountCents > 0
          ? `${formatEmailUsdCents(order.amountCents)} total`
          : 'Free',
      ].join(' · ')
    : '';

  // Escape user-controlled data to prevent XSS
  const safeTitle = escapeHtml(event.title);
  const safeBuyerName = escapeHtml(buyerName);
  const safeLocation = event.location ? escapeHtml(event.location) : '';
  const safeQrSource = escapeHtml(qrCodeSource);

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Ticket secured~ (｡•̀ᴗ-)✧
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Thanks for your purchase, ${safeBuyerName}.
      </p>
      <div style="margin: 24px 0; padding: 20px 0; border-top: 1px solid ${baseStyles.border}; border-bottom: 1px solid ${baseStyles.border};">
          <p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">EVENT DETAILS</p>
          <p style="margin: 0 0 4px 0; font-size: 18px; font-weight: 600; color: ${baseStyles.accentPink};">${safeTitle}</p>
          <p style="margin: 0 0 4px 0; font-size: 16px; color: ${baseStyles.textLight};">${escapeHtml(dateStr)}</p>
          ${safeLocation ? `<p style="margin: 0; font-size: 16px; color: ${baseStyles.textMuted};">${safeLocation}</p>` : ''}
          ${orderLine ? `<p style="margin: 12px 0 0 0; font-size: 16px; color: ${baseStyles.textLight};">${escapeHtml(orderLine)}</p>` : ''}
      </div>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Your ticket PDF is attached~ keep the QR code handy for the door.
      </p>

      <div style="text-align: center; margin: 32px 0;">
          <img src="${safeQrSource}" alt="Ticket QR Code" width="200" height="200" style="display: inline-block; border: 4px solid ${baseStyles.textLight}; border-radius: 8px;"/>
      </div>

      <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 1.6; color: ${baseStyles.textDim};">
          See u there &lt;3 have fun, stay safe, look out for each other.
      </p>
      ${buildCodeOfConductEmailBlock(community)}
      ${
        isGuest
          ? `
      <div style="margin: 32px 0 0 0; padding: 20px 0 0 0; border-top: 1px solid ${baseStyles.border};">
          <p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">psst~</p>
          <p style="margin: 0 0 16px 0; font-size: 15px; line-height: 1.6; color: ${baseStyles.textMuted};">
              Want to keep your tickets safe? Make an account and they'll be waiting for you next time. (＾▽＾)
          </p>
          ${ctaButton(loginSignupUrl(resolveSiteUrl(), '/tickets'), 'Create Account')}
      </div>
      `
          : ''
      }
  `;

  // A subject is plain text and wrapEmail escapes the preview line, so both take
  // the title as typed. Only the HTML above needs safeTitle.
  return {
    subject: `Your ticket for ${event.title}`,
    html: wrapEmail(content, `Your ticket for ${event.title} is ready.`),
  };
}

export function resaleAvailableTemplate(
  event: {title: string; date: string; endDate?: string; location?: string},
  eventId: string,
): {subject: string; html: string} {
  const safeTitle = escapeHtml(event.title);
  const safeLocation = event.location ? escapeHtml(event.location) : '';
  const dateStr = formatEventDateTime(event);
  const siteUrl = resolveSiteUrl();
  const eventUrl = `${siteUrl}/events/${eventId}`;

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Resale ticket available
      </h2>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Heads up~ someone just listed a resale ticket for ${safeTitle}. If you're still looking, take a peek before it disappears. (•̀ᴗ•́ )و
      </p>
      <div style="margin: 24px 0; padding: 20px 0; border-top: 1px solid ${baseStyles.border}; border-bottom: 1px solid ${baseStyles.border};">
          <p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">EVENT DETAILS</p>
          <p style="margin: 0 0 4px 0; font-size: 18px; font-weight: 600; color: ${baseStyles.accentPink};">${safeTitle}</p>
          <p style="margin: 0 0 4px 0; font-size: 16px; color: ${baseStyles.textLight};">${escapeHtml(dateStr)}</p>
          ${safeLocation ? `<p style="margin: 0; font-size: 16px; color: ${baseStyles.textMuted};">${safeLocation}</p>` : ''}
      </div>
      ${ctaButton(eventUrl, 'View Resale Tickets')}
  `;

  return {
    subject: `Resale ticket available for ${event.title}`,
    html: wrapEmail(content, `Resale ticket available for ${event.title}`),
  };
}

/**
 * "4.2", "10": one decimal with no trailing zero, the same rounding the
 * tickets page shows the seller when they list.
 */
function formatFeePercent(pct: number): string {
  return String(Number(pct.toFixed(1)));
}

/**
 * Sent to the seller when their resale listing sells. Goes out at settlement,
 * in the same mutation that queues the Stripe refund, so the copy says the
 * refund is on its way, not that it has landed.
 *
 * `amounts` is null when there is no refundable seller payment
 * (complimentary or imported ticket). The cents values come straight from
 * settlement so the breakdown rows always add up.
 */
export function resaleSoldTemplate(args: {
  event: {title: string; date: string; endDate?: string; location?: string};
  sellerName?: string;
  amounts: {
    paidCents: number;
    resaleFeeCents: number;
    resaleFeePct: number;
    refundCents: number;
  } | null;
}): {subject: string; html: string} {
  const {event, sellerName, amounts} = args;
  const safeTitle = escapeHtml(event.title);
  const safeLocation = event.location ? escapeHtml(event.location) : '';
  const dateStr = formatEventDateTime(event);
  const ticketsUrl = `${resolveSiteUrl()}/tickets`;
  const refundCents = amounts?.refundCents ?? 0;
  const hasRefund = refundCents > 0;
  const showBreakdown =
    amounts !== null && amounts.paidCents > 0 && amounts.resaleFeeCents > 0;
  const refundFormatted = formatEmailUsdCents(refundCents);

  const greeting = sellerName
    ? `<p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Hey ${escapeHtml(sellerName)},
      </p>`
    : '';

  let refundCopy: string;
  if (hasRefund) {
    refundCopy = `A refund of <strong style="color: ${baseStyles.textLight};">${escapeHtml(refundFormatted)}</strong> is on its way back to your original payment method. Depending on your bank, it can take several days to show up.`;
  } else if (showBreakdown) {
    refundCopy = `The resale fee covered the full amount you paid, so there's no refund on this one.`;
  } else {
    refundCopy = `No refund is owed on this one, so there's nothing else you need to do.`;
  }
  const refundBlock = `<p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${refundCopy}
      </p>`;

  const rowCell = `padding: 10px 0; border-bottom: 1px solid ${baseStyles.border};`;
  const breakdownBlock = showBreakdown
    ? `<p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">REFUND BREAKDOWN</p>
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="width: 100%; border-collapse: collapse; margin-bottom: 8px;">
        <tbody>
          <tr>
            <td style="${rowCell} color: ${baseStyles.textMuted};">You paid</td>
            <td style="${rowCell} color: ${baseStyles.textLight}; text-align: right;">${escapeHtml(formatEmailUsdCents(amounts.paidCents))}</td>
          </tr>
          <tr>
            <td style="${rowCell} color: ${baseStyles.textMuted};">Resale fee (${escapeHtml(formatFeePercent(amounts.resaleFeePct))}%)</td>
            <td style="${rowCell} color: ${baseStyles.textLight}; text-align: right;">-${escapeHtml(formatEmailUsdCents(amounts.resaleFeeCents))}</td>
          </tr>
          <tr>
            <td style="padding: 10px 0; color: ${baseStyles.textLight}; font-weight: 600;">Your refund</td>
            <td style="padding: 10px 0; color: ${baseStyles.textLight}; font-weight: 600; text-align: right;">${escapeHtml(refundFormatted)}</td>
          </tr>
        </tbody>
      </table>
      <p style="margin: 0 0 24px 0; font-size: 13px; line-height: 1.5; color: ${baseStyles.textDim};">
          This fee is set by the event organizer. It helps cover card processing fees, which aren't refunded.
      </p>`
    : '';

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Your ticket sold~ <span style="white-space: nowrap;">(ﾉ◕ヮ◕)ﾉ</span>
      </h2>
      ${greeting}
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Someone picked up the resale ticket you listed for <strong style="color: ${baseStyles.textLight};">${safeTitle}</strong>.
      </p>
      <div style="margin: 24px 0; padding: 20px 0; border-top: 1px solid ${baseStyles.border}; border-bottom: 1px solid ${baseStyles.border};">
          <p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">EVENT DETAILS</p>
          <p style="margin: 0 0 4px 0; font-size: 18px; font-weight: 600; color: ${baseStyles.accentPink};">${safeTitle}</p>
          <p style="margin: 0 0 4px 0; font-size: 16px; color: ${baseStyles.textLight};">${escapeHtml(dateStr)}</p>
          ${safeLocation ? `<p style="margin: 0; font-size: 16px; color: ${baseStyles.textMuted};">${safeLocation}</p>` : ''}
      </div>
      ${refundBlock}
      ${breakdownBlock}
      ${ctaButton(ticketsUrl, 'View My Tickets')}
      <p style="margin: 24px 0 0 0; font-size: 13px; line-height: 1.5; color: ${baseStyles.textDim};">
          If anything looks off, reply to this email and we'll sort it out~
      </p>
  `;

  return {
    subject: `Your resale ticket for ${event.title} sold`,
    html: wrapEmail(
      content,
      hasRefund
        ? `Your ticket sold. A ${refundFormatted} refund is on its way.`
        : `Your resale ticket for ${event.title} sold.`,
    ),
  };
}

function escapeAndFormatMultiline(text: string): string {
  return escapeHtml(text).replace(/\n/g, '<br />');
}

export function ticketPurchaseReminderTemplate(args: {
  event: {
    _id: string;
    title: string;
    date: string;
    endDate?: string;
    location?: string;
  };
  organizer: {id: string; name: string};
  message: string;
  /**
   * Optional pre-rendered, inline-styled rich HTML fragment (from
   * lib/email/rich_text_render.ts). When present, it replaces the plain-text
   * body render; `message` is still used for the plain-text email part.
   */
  bodyHtml?: string;
  siteUrl: string;
  apiSiteUrl?: string;
  unsubToken: string;
  preferenceCenterUrl: string;
}): {html: string; text: string; headers: Record<string, string>} {
  const {
    event,
    organizer,
    message,
    bodyHtml,
    siteUrl,
    apiSiteUrl = siteUrl,
    unsubToken,
    preferenceCenterUrl,
  } = args;
  const safeTitle = escapeHtml(event.title);
  const safeOrganizerName = escapeHtml(organizer.name);
  const safeLocation = event.location ? escapeHtml(event.location) : '';
  // Rich path injects trusted, already-sanitized HTML (block-level elements
  // require a <div>, not the legacy <p>); plain path escapes + linebreaks.
  const messageBlock =
    bodyHtml !== undefined
      ? `<div style="color: ${baseStyles.textMuted}; font-size: 16px; line-height: 1.6; margin: 0 0 16px 0;">${bodyHtml}</div>`
      : `<p style="margin: 0 0 16px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${escapeAndFormatMultiline(message)}
      </p>`;
  const ticketUrl = `${siteUrl}/events/${event._id}`;
  const unsubUrl = `${apiSiteUrl}/api/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
  const oneClickUnsubUrl = `${apiSiteUrl}/api/unsubscribe/one-click?token=${encodeURIComponent(unsubToken)}`;
  const listId = `Braket Tickets ${organizer.id} <reminders.${organizer.id}.braket.gay>`;
  const dateStr = formatEventDateTime(event);

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Ticket reminder for ${safeTitle}
      </h2>
      ${messageBlock}
      <div style="margin: 24px 0; padding: 20px 0; border-top: 1px solid ${baseStyles.border}; border-bottom: 1px solid ${baseStyles.border};">
          <p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">EVENT DETAILS</p>
          <p style="margin: 0 0 4px 0; font-size: 18px; font-weight: 600; color: ${baseStyles.accentPink};">${safeTitle}</p>
          <p style="margin: 0 0 4px 0; font-size: 16px; color: ${baseStyles.textLight};">${escapeHtml(dateStr)}</p>
          ${safeLocation ? `<p style="margin: 0; font-size: 16px; color: ${baseStyles.textMuted};">${safeLocation}</p>` : ''}
      </div>
      ${ctaButton(ticketUrl, 'Get Your Ticket')}

      <hr style="border: none; border-top: 1px solid ${baseStyles.border}; margin: 32px 0 20px;" />

      <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
                 font-family: 'Uncut Sans', sans-serif;">
        This is a ticket reminder from Braket Tickets on behalf of ${safeOrganizerName}.
      </p>
      <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
                 font-family: 'Uncut Sans', sans-serif;">
        &copy; ${new Date().getFullYear()} Braket Tickets &middot; Braket LLC, 480A Clementina St, San Francisco, CA 94103
      </p>
      <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0;
                 font-family: 'Uncut Sans', sans-serif;">
        You're receiving this because you're an approved member of ${safeOrganizerName}'s community. &middot;
        <a href="${escapeHtml(unsubUrl)}" style="color: ${baseStyles.accentPink}; text-decoration: underline;">
          Unsubscribe from future emails from ${safeOrganizerName}
        </a>
        &middot;
        <a href="${escapeHtml(preferenceCenterUrl)}" style="color: ${baseStyles.textMuted}; text-decoration: underline;">
          Manage email preferences
        </a>
      </p>
  `;

  const textLines = [
    `Ticket reminder for ${event.title}`,
    `${dateStr}${event.location ? ` · ${event.location}` : ''}`,
    '',
    message,
    '',
    `Get your ticket: ${ticketUrl}`,
    `Unsubscribe from future emails from ${organizer.name}: ${unsubUrl}`,
    `Manage email preferences: ${preferenceCenterUrl}`,
    '',
    `© ${new Date().getFullYear()} Braket Tickets · Braket LLC, 480A Clementina St, San Francisco, CA 94103`,
  ];

  return {
    html: wrapEmail(content, `ticket reminder for ${event.title}`, {
      includeLegacyFooter: false,
    }),
    text: textLines.join('\n'),
    headers: {
      'List-ID': listId,
      'List-Unsubscribe': `<${oneClickUnsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

export function guestCheckoutResumeTemplate(args: {
  email: string;
  resumeUrl: string;
  eventTitle?: string;
}): {subject: string; html: string} {
  const safeEmail = escapeHtml(args.email);
  const safeEventTitle = args.eventTitle
    ? escapeHtml(args.eventTitle)
    : 'your event';

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Resume your guest checkout
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          We found an active guest checkout for <strong>${safeEmail}</strong>.
      </p>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Use the link below to resume checkout for ${safeEventTitle} on this device.
      </p>
      ${ctaButton(args.resumeUrl, 'Resume Checkout')}
      <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 1.6; color: ${baseStyles.textDim};">
          If you did not start this checkout, you can ignore this email.
      </p>
  `;

  return {
    subject: 'Resume your guest checkout',
    html: wrapEmail(content, 'Resume your guest checkout'),
  };
}

export function applicationApprovedTemplate(
  userName: string,
  communityName = 'Braket Tickets',
  communityParam?: string,
): {
  subject: string;
  html: string;
} {
  const safeName = escapeHtml(userName);
  const eventsUrl = communityEventsUrl(resolveSiteUrl(), communityParam);
  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Approved! \\o/
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Hey ${safeName},
      </p>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Approved~ thanks for taking care with the process. (^_^)
      </p>
      ${ctaButton(eventsUrl, 'View Events')}
  `;

  return {
    subject: `You're approved for ${communityName}. Yipee!`,
    html: wrapEmail(content, `You're approved for ${communityName}. Yipee!`),
  };
}

export function applicationRejectedTemplate(
  userName: string,
  reason?: string,
  communityName = 'Braket Tickets',
): {
  subject: string;
  html: string;
} {
  const safeName = escapeHtml(userName);
  const reasonBlock = reason
    ? `<p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Reason: ${escapeHtml(reason)}
      </p>`
    : '';
  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Application status update
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Hi ${safeName},
      </p>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Thanks for applying. After review, we're not able to approve your application at this time.
      </p>
      ${reasonBlock}
  `;

  return {
    subject: `Update on your ${communityName} application`,
    html: wrapEmail(content, `Update on your ${communityName} application`),
  };
}

/**
 * Email broadcast to all ticket holders / guests for an event.
 * Renders a plain-text admin message inside the branded wrapper
 * with a "View Event" CTA.
 */
export function eventBroadcastTemplate(args: {
  event: {
    _id: string;
    title: string;
    date: string;
    endDate?: string;
    location?: string;
  };
  organizer: {id: string; name: string};
  message: string;
  /**
   * Optional pre-rendered, inline-styled rich HTML fragment (from
   * lib/email/rich_text_render.ts). When present, it replaces the plain-text
   * body render; `message` is still used for the plain-text email part.
   */
  bodyHtml?: string;
  siteUrl: string;
  apiSiteUrl?: string;
  unsubToken: string;
  preferenceCenterUrl: string;
}): {html: string; text: string; headers: Record<string, string>} {
  const {
    event,
    organizer,
    message,
    bodyHtml,
    siteUrl,
    apiSiteUrl = siteUrl,
    unsubToken,
    preferenceCenterUrl,
  } = args;
  const safeTitle = escapeHtml(event.title);
  const safeOrganizerName = escapeHtml(organizer.name);
  const safeLocation = event.location ? escapeHtml(event.location) : null;
  // Rich path injects trusted, already-sanitized HTML; plain path escapes +
  // linebreaks. Both render inside the existing block-level <div> wrapper.
  const messageBody =
    bodyHtml !== undefined ? bodyHtml : escapeAndFormatMultiline(message);
  const eventDate = formatEventDateTime(event);
  const eventUrl = `${siteUrl}/events/${event._id}`;
  const unsubUrl = `${apiSiteUrl}/api/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
  const oneClickUnsubUrl = `${apiSiteUrl}/api/unsubscribe/one-click?token=${encodeURIComponent(unsubToken)}`;
  const listId = `Braket Tickets ${organizer.id} <broadcasts.${organizer.id}.braket.gay>`;

  const content = `
    <h1 style="font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; color: ${baseStyles.textLight}; font-size: 24px; line-height: 1.15; margin-bottom: 4px;">
      ${safeTitle}
    </h1>
    <p style="color: ${baseStyles.textMuted}; font-size: 14px; margin-top: 0; margin-bottom: 20px; font-family: 'Space Mono', 'Courier New', monospace;">
      ${escapeHtml(eventDate)}${safeLocation ? ` · ${safeLocation}` : ''}
    </p>
    <div style="color: ${baseStyles.textLight}; font-size: 16px; line-height: 1.6; margin-bottom: 24px;">
      ${messageBody}
    </div>
    ${ctaButton(eventUrl, 'View Event')}

    <hr style="border: none; border-top: 1px solid ${baseStyles.border}; margin: 32px 0 20px;" />

    <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
               font-family: 'Uncut Sans', sans-serif;">
      This is a broadcast email from Braket Tickets on behalf of ${safeOrganizerName}.
    </p>
    <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
               font-family: 'Uncut Sans', sans-serif;">
      © ${new Date().getFullYear()} Braket Tickets · Braket LLC, 480A Clementina St, San Francisco, CA 94103
    </p>
    <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0;
               font-family: 'Uncut Sans', sans-serif;">
      You're receiving this because you bought a ticket or were added to the guest list for ${safeTitle}. ·
      <a href="${escapeHtml(unsubUrl)}" style="color: ${baseStyles.accentPink}; text-decoration: underline;">
        Unsubscribe from future emails from ${safeOrganizerName}
      </a>
      ·
      <a href="${escapeHtml(preferenceCenterUrl)}" style="color: ${baseStyles.textMuted}; text-decoration: underline;">
        Manage email preferences
      </a>
    </p>
  `;

  const textLines = [
    `${event.title}`,
    `${eventDate}${event.location ? ` · ${event.location}` : ''}`,
    '',
    message,
    '',
    `View event: ${eventUrl}`,
    `Unsubscribe from future emails from ${organizer.name}: ${unsubUrl}`,
    `Manage email preferences: ${preferenceCenterUrl}`,
    '',
    'Braket LLC, 480A Clementina St, San Francisco, CA 94103',
  ];

  return {
    html: wrapEmail(content, `Update for ${event.title}`, {
      includeLegacyFooter: false,
    }),
    text: textLines.join('\n'),
    headers: {
      'List-ID': listId,
      'List-Unsubscribe': `<${oneClickUnsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

export function vettingSubmissionTemplate(
  adminName: string,
  applicantName: string,
  submittedAt: number,
  communityName: string,
  communityParam: string,
): {subject: string; html: string} {
  const safeAdmin = escapeHtml(adminName);
  const safeApplicant = escapeHtml(applicantName);
  const safeCommunity = escapeHtml(communityName);
  const siteUrl = resolveSiteUrl();
  const reviewUrl = communityAdminPendingUrl(siteUrl, communityParam);
  const timeStr = formatVettingSubmissionTime(submittedAt);

  const content = `
    <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
      New app for ${safeCommunity}
    </h2>
    <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
      Hey ${safeAdmin},
    </p>
    <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
      <strong style="color: ${baseStyles.textLight};">${safeApplicant}</strong> submitted a vetting app at ${timeStr}. Take a look when you get a chance.
    </p>
    ${ctaButton(reviewUrl, 'Review Application')}
  `;

  return {
    subject: `New vetting app from ${applicantName}`,
    html: wrapEmail(content, `New app for ${communityName}`),
  };
}

export function vettingDigestTemplate(
  adminName: string,
  communityName: string,
  applications: Array<{name: string; submittedAt: number}>,
  communityParam: string,
): {subject: string; html: string} {
  const safeAdmin = escapeHtml(adminName);
  const safeCommunity = escapeHtml(communityName);
  const siteUrl = resolveSiteUrl();
  const reviewUrl = communityAdminPendingUrl(siteUrl, communityParam);
  const count = applications.length;

  const appRows = applications
    .map((app) => {
      const safeName = escapeHtml(app.name);
      const timeStr = formatVettingSubmissionTime(app.submittedAt);
      return `
        <tr>
          <td style="padding: 10px 0; color: ${baseStyles.textLight}; border-bottom: 1px solid ${baseStyles.border};">
            ${safeName}
          </td>
          <td style="padding: 10px 0; color: ${baseStyles.textMuted}; border-bottom: 1px solid ${baseStyles.border}; text-align: right; font-size: 13px;">
            ${timeStr}
          </td>
        </tr>
      `;
    })
    .join('');

  const content = `
    <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
      Vetting digest for ${safeCommunity}
    </h2>
    <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
      Hey ${safeAdmin},
    </p>
    <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
      <strong style="color: ${baseStyles.accentPink};">${count} app${count === 1 ? '' : 's'}</strong> came in since the last digest. Review when you have a minute. (｀・ω・´)ゞ
    </p>
    <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px;">
      <thead>
        <tr>
          <th style="text-align: left; padding: 8px 0; font-size: 12px; color: ${baseStyles.textDim}; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1px solid ${baseStyles.border};">
            APPLICANT
          </th>
          <th style="text-align: right; padding: 8px 0; font-size: 12px; color: ${baseStyles.textDim}; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1px solid ${baseStyles.border};">
            SUBMITTED
          </th>
        </tr>
      </thead>
      <tbody>
        ${appRows}
      </tbody>
    </table>
    ${ctaButton(reviewUrl, 'Open Review Queue')}
  `;

  return {
    subject: `${count} vetting app${count === 1 ? '' : 's'} waiting for ${communityName}`,
    html: wrapEmail(content, `Vetting digest for ${communityName}`),
  };
}

function communityAdminPendingUrl(
  siteUrl: string,
  communityParam: string,
): string {
  return `${siteUrl}/community-admin/pending?community=${encodeURIComponent(communityParam)}`;
}

export function adminInviteTemplate(
  communityName: string,
  redeemUrl: string,
  inviterName: string,
): {subject: string; html: string; text: string} {
  const safeName = escapeHtml(communityName);
  const safeInviter = escapeHtml(inviterName);

  const content = `
    <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
        You've been invited to manage ${safeName}
    </h2>
    <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
        ${safeInviter} invited you to help manage <strong style="color: ${baseStyles.textLight};">${safeName}</strong> on Braket Tickets.
    </p>
    <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
        You'll be able to review member applications, manage events, and configure vetting.
    </p>
    ${ctaButton(redeemUrl, 'Accept Invitation')}
    <p style="margin: 24px 0 0 0; font-size: 14px; line-height: 1.6; color: ${baseStyles.textDim};">
        This invitation expires in 7 days. If you weren't expecting this, you can ignore it.
    </p>
  `;

  return {
    subject: `You're invited to manage ${communityName} on Braket Tickets`,
    text: `${inviterName} invited you to help manage ${communityName} on Braket Tickets. Accept here: ${redeemUrl}\n\nThis invitation expires in 7 days.`,
    html: wrapEmail(content, `You've been invited to manage ${communityName}`),
  };
}

/**
 * Marketing email announcing a new event to opted-in community members.
 * CAN-SPAM compliant: physical address, marketing disclosure, one-click unsub.
 */
export function eventAnnouncementTemplate(args: {
  delivery: {
    clickUrl: string;
    openPixelUrl: string;
  };
  event: {
    _id: string;
    title: string;
    date: string;
    endDate?: string;
    location?: string;
    description?: string;
  };
  organizer: {id: string; name: string};
  unsubToken: string;
  siteUrl: string;
  apiSiteUrl?: string;
  vettedViaCommunityNames?: string[];
}): {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
} {
  const {
    delivery,
    event,
    organizer,
    unsubToken,
    siteUrl,
    apiSiteUrl = siteUrl,
    vettedViaCommunityNames,
  } = args;
  const safeTitle = escapeHtml(event.title);
  const safeOrgName = escapeHtml(organizer.name);
  const safeLocation = event.location ? escapeHtml(event.location) : null;
  const eventDate = formatEventDateTime(event);
  const safeDesc = event.description
    ? escapeHtml(event.description.slice(0, 300)) +
      (event.description.length > 300 ? '…' : '')
    : null;

  const eventUrl = `${siteUrl}/events/${event._id}`;
  const unsubUrl = `${apiSiteUrl}/api/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
  const oneClickUnsubUrl = `${apiSiteUrl}/api/unsubscribe/one-click?token=${encodeURIComponent(unsubToken)}`;
  const prefsUrl = `${siteUrl}/account#email-preferences`;
  const listId = `Braket Tickets ${organizer.id} <announcements.${organizer.id}.braket.gay>`;

  // Build trust-link attribution text when the recipient arrived via a trusted organizer.
  const communities = vettedViaCommunityNames ?? [];
  let attributionText: string | null = null;
  if (communities.length > 0) {
    let communityList: string;
    if (communities.length === 1) {
      communityList = communities[0];
    } else if (communities.length === 2) {
      communityList = `${communities[0]} and ${communities[1]}`;
    } else {
      const allButLast = communities.slice(0, -1).join(', ');
      communityList = `${allButLast}, and ${communities[communities.length - 1]}`;
    }
    const verb = communities.length === 1 ? 'shares' : 'share';
    attributionText = `You're receiving this because you're a member of ${communityList}, who ${verb} vetting with ${organizer.name}.`;
  }

  const content = `
    <p style="font-size: 11px; font-family: 'Space Mono', monospace;
               color: ${baseStyles.textDim}; text-transform: uppercase;
               letter-spacing: 2px; margin: 0 0 8px;">
      NEW EVENT FROM ${safeOrgName}
    </p>

    <h1 style="font-family: 'Syne', 'Chakra Petch', sans-serif; color: ${baseStyles.textLight};
                font-size: 28px; margin: 0 0 8px; line-height: 1.2;">
      ${safeTitle}
    </h1>

    <p style="color: ${baseStyles.textMuted}; font-size: 14px; margin: 0 0 ${safeDesc ? '20px' : '24px'};
               font-family: 'Space Mono', monospace;">
      ${escapeHtml(eventDate)}${safeLocation ? ` · ${safeLocation}` : ''}
    </p>

    ${
      safeDesc
        ? `<p style="color: ${baseStyles.textLight}; font-size: 15px; line-height: 1.6;
                  margin: 0 0 24px; font-family: 'Uncut Sans', sans-serif;">
            ${safeDesc}
          </p>`
        : ''
    }

    ${ctaButton(delivery.clickUrl, 'Get Tickets')}

    <hr style="border: none; border-top: 1px solid ${baseStyles.border}; margin: 32px 0 20px;" />

    ${
      attributionText
        ? `<p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
               font-family: 'Uncut Sans', sans-serif;">
        ${escapeHtml(attributionText)}
      </p>`
        : ''
    }

    <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
               font-family: 'Uncut Sans', sans-serif;">
      This is a marketing email from Braket Tickets on behalf of ${safeOrgName}.
    </p>
    <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0 0 8px;
               font-family: 'Uncut Sans', sans-serif;">
      © ${new Date().getFullYear()} Braket Tickets · Braket LLC, 480A Clementina St, San Francisco, CA 94103
    </p>
    <p style="color: ${baseStyles.textDim}; font-size: 12px; margin: 0;
               font-family: 'Uncut Sans', sans-serif;">
      You're receiving this because you're opted in to event updates from ${safeOrgName}. ·
      <a href="${escapeHtml(unsubUrl)}" style="color: ${baseStyles.accentPink}; text-decoration: underline;">
        Unsubscribe from ${safeOrgName}
      </a>
      ·
      <a href="${escapeHtml(prefsUrl)}" style="color: ${baseStyles.textMuted}; text-decoration: underline;">
        Manage all email preferences
      </a>
    </p>

    <img
      src="${escapeHtml(delivery.openPixelUrl)}"
      alt=""
      width="1"
      height="1"
      style="display: block; width: 1px; height: 1px; opacity: 0; overflow: hidden;"
    />`;

  const textLines = [
    `NEW EVENT FROM ${organizer.name.toUpperCase()}`,
    event.title,
    `${eventDate}${event.location ? ` · ${event.location}` : ''}`,
    event.description
      ? `${event.description.slice(0, 300)}${event.description.length > 300 ? '…' : ''}`
      : null,
    '',
    `Get tickets: ${eventUrl}`,
    attributionText,
    `Unsubscribe from ${organizer.name}: ${unsubUrl}`,
    `Manage all email preferences: ${prefsUrl}`,
    '',
    'Braket LLC, 480A Clementina St, San Francisco, CA 94103',
  ].filter((line): line is string => line !== null);

  return {
    subject: `New event: ${event.title} from ${organizer.name}`,
    text: textLines.join('\n'),
    html: wrapEmail(
      content,
      `New event from ${organizer.name}: ${event.title}`,
      {
        includeLegacyFooter: false,
      },
    ),
    headers: {
      'List-ID': listId,
      'List-Unsubscribe': `<${oneClickUnsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

export function payoutSentTemplate(
  organizerName: string,
  amountFormatted: string,
  eventTitle: string,
  eventId: string,
  communityParam: string,
): {subject: string; html: string} {
  const siteUrl = resolveSiteUrl();
  const safeName = escapeHtml(organizerName);
  const safeTitle = escapeHtml(eventTitle);
  const safeAmount = escapeHtml(amountFormatted);
  const eventUrl = communityAdminEventUrl(siteUrl, eventId, communityParam);

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          Payout sent
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Hey ${safeName},
      </p>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          We sent <strong style="color: ${baseStyles.textLight};">${safeAmount}</strong> to your bank account
          for <strong style="color: ${baseStyles.textLight};">${safeTitle}</strong>.
      </p>
      <p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          It usually lands in 1-2 business days, depending on your bank.
      </p>
      ${ctaButton(eventUrl, 'View Event')}
      <p style="margin: 24px 0 0 0; font-size: 13px; line-height: 1.5; color: ${baseStyles.textDim};">
          If anything looks off, reply to this email and we'll sort it out~
      </p>
  `;

  return {
    subject: `Payout sent for ${eventTitle}`,
    html: wrapEmail(content, `Payout sent for ${amountFormatted}`),
  };
}

/**
 * Buyer-facing confirmation for a processed refund (CUJ 6.9 step 5).
 *
 * Covers paid refunds (partial or complete) and zero-dollar ticket
 * cancellations on paid orders whose money was already returned by an
 * earlier refund. `ticketsRefunded` is the count cancelled by THIS refund;
 * it can be 0 for money-only adjustments reconciled from external Stripe
 * refunds. `ticketsRemaining` is the count still usable on the order
 * afterwards, so a partial cancellation names itself ("1 of your tickets")
 * instead of reading as if the whole order was cancelled.
 *
 * Free orders (`isFreeOrder`) get cancellation framing instead: no money
 * moved and none will, so "refund" vocabulary would read like a billing
 * error. The email's job there is telling the holder their entry credential
 * no longer works.
 */
export function refundConfirmationTemplate(args: {
  event: {title: string; date: string; endDate?: string; location?: string};
  refundedAmountCents: number;
  currency: 'USD';
  ticketsRefunded: number;
  ticketsRemaining: number;
  /**
   * The subset of `ticketsRemaining` not yet checked in. Only these are
   * called "still valid": a scanned ticket has already been used for entry.
   */
  validTicketsRemaining: number;
  /** Subject scope: "refund" vs "partial refund". */
  isFullRefund: boolean;
  /**
   * Every cent of the order is back. Separate from `isFullRefund`: a seller
   * whose tickets sold on resale has no tickets left, but kept-fee money
   * never came back, so "fully refunded" would be false.
   */
  isOrderFullyRefunded: boolean;
  isFreeOrder: boolean;
  supportEmail?: string;
}): {subject: string; html: string} {
  const safeTitle = escapeHtml(args.event.title);
  const safeLocation = args.event.location
    ? escapeHtml(args.event.location)
    : '';
  const dateStr = formatEventDateTime(args.event);
  const isZeroDollar = args.refundedAmountCents === 0;
  const amountFormatted = `${formatEmailUsdCents(args.refundedAmountCents)} ${args.currency}`;
  const safeAmount = escapeHtml(amountFormatted);
  const plural = args.ticketsRefunded > 1;
  const someTicketsRemain = args.ticketsRemaining > 0;
  // Cancellation framing, shared by free orders and by paid-order
  // applications that moved no money: a "refund" subject on an email that
  // says no money moved reads like a billing error. When tickets remain on
  // the order, the subject and heading name the count so the inbox preview
  // does not read as the whole order being cancelled. Subjects are plain
  // text, not HTML, so they use the raw title.
  const cancellationHeading = someTicketsRemain
    ? `${args.ticketsRefunded} ${plural ? 'tickets' : 'ticket'} cancelled`
    : plural
      ? 'Tickets cancelled'
      : 'Ticket cancelled';
  const cancellationSubject = someTicketsRemain
    ? `${args.ticketsRefunded} of your tickets for ${args.event.title} ${plural ? 'were' : 'was'} cancelled`
    : plural
      ? `Your tickets for ${args.event.title} were cancelled`
      : `Your ticket for ${args.event.title} was cancelled`;

  const ticketsLine =
    args.ticketsRefunded === 0
      ? 'No tickets were cancelled for this refund.'
      : someTicketsRemain
        ? args.ticketsRefunded === 1
          ? '1 of your tickets has been cancelled and can no longer be used for entry.'
          : `${args.ticketsRefunded} of your tickets have been cancelled and can no longer be used for entry.`
        : args.ticketsRefunded === 1
          ? 'Your ticket has been cancelled and can no longer be used for entry.'
          : `${args.ticketsRefunded} tickets have been cancelled and can no longer be used for entry.`;
  // Only unscanned tickets are "still valid". When some remaining tickets
  // are already checked in, count the valid ones without calling them "your
  // other"; when none are valid, say nothing about validity.
  const valid = args.validTicketsRemaining;
  const remainingTicketsLine =
    valid === 0
      ? ''
      : valid === args.ticketsRemaining
        ? valid === 1
          ? 'Your other ticket is still valid.'
          : `Your other ${valid} tickets are still valid.`
        : valid === 1
          ? '1 ticket on your order is still valid.'
          : `${valid} tickets on your order are still valid.`;

  const supportLine = args.supportEmail
    ? `Questions? Reach us at <a href="mailto:${escapeHtml(args.supportEmail)}" style="color: ${baseStyles.accentViolet}; text-decoration: underline;">${escapeHtml(args.supportEmail)}</a> or just reply to this email~`
    : 'Questions? Just reply to this email and we’ll sort it out~';

  const eventDetailsBlock = `
      <div style="margin: 24px 0; padding: 20px 0; border-top: 1px solid ${baseStyles.border}; border-bottom: 1px solid ${baseStyles.border};">
          <p style="margin: 0 0 8px 0; font-size: 11px; color: ${baseStyles.textDim}; font-family: 'Space Mono', 'Courier New', monospace; text-transform: uppercase; letter-spacing: 1.5px;">EVENT DETAILS</p>
          <p style="margin: 0 0 4px 0; font-size: 18px; font-weight: 600; color: ${baseStyles.accentPink};">${safeTitle}</p>
          <p style="margin: 0 0 4px 0; font-size: 16px; color: ${baseStyles.textLight};">${escapeHtml(dateStr)}</p>
          ${safeLocation ? `<p style="margin: 0; font-size: 16px; color: ${baseStyles.textMuted};">${safeLocation}</p>` : ''}
      </div>
  `;
  const supportBlock = `
      <p style="margin: 24px 0 0 0; font-size: 13px; line-height: 1.5; color: ${baseStyles.textDim};">
          ${supportLine}
      </p>
  `;

  if (args.isFreeOrder) {
    const heading = cancellationHeading;
    const freeLine = plural
      ? 'They were free tickets, so there’s no charge to send back.'
      : 'It was a free ticket, so there’s no charge to send back.';
    const remainingLine = remainingTicketsLine
      ? `<p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${remainingTicketsLine}
      </p>`
      : '';
    const subject = cancellationSubject;

    const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          ${heading}
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${ticketsLine}
      </p>
      ${remainingLine}
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${freeLine}
      </p>
      ${eventDetailsBlock}
      ${supportBlock}
  `;

    return {subject, html: wrapEmail(content, `${subject}.`)};
  }

  // Zero-dollar refunds on paid orders cancel tickets without recording new
  // money (e.g. force-cancelling used tickets after an external full refund,
  // or a webhook whose cumulative total covers a refund confirmed
  // separately). The copy stays neutral: the code knows no new money was
  // recorded, not where the money came from.
  const moneyLine = isZeroDollar
    ? 'This cancellation didn’t send any additional money back.'
    : `We sent <strong style="color: ${baseStyles.textLight};">${safeAmount}</strong> back to your original payment method.`;

  const settlementLine = isZeroDollar
    ? ''
    : `<p style="margin: 0 0 24px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          Refunds usually land back on your card within several business days, depending on your bank.
      </p>`;

  // Scope in plain words instead of a "(partial refund)" label: say what it
  // means for the rest of the order.
  const scopeLine = args.isOrderFullyRefunded
    ? 'Your order is now fully refunded.'
    : !someTicketsRemain
      ? ''
      : args.ticketsRefunded > 0 && remainingTicketsLine
        ? remainingTicketsLine
        : 'The rest of your order is unchanged.';

  const content = `
      <h2 style="margin: 0 0 16px 0; font-family: 'Syne', 'Chakra Petch', system-ui, sans-serif; font-size: 24px; line-height: 1.15; font-weight: 700; color: ${baseStyles.textLight};">
          ${isZeroDollar ? cancellationHeading : 'Refund confirmed'}
      </h2>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${moneyLine}
      </p>
      <p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${ticketsLine}
      </p>
      ${
        scopeLine
          ? `<p style="margin: 0 0 8px 0; font-size: 16px; line-height: 1.6; color: ${baseStyles.textMuted};">
          ${scopeLine}
      </p>`
          : ''
      }
      ${eventDetailsBlock}
      ${settlementLine}
      ${supportBlock}
  `;

  if (isZeroDollar) {
    return {
      subject: cancellationSubject,
      html: wrapEmail(content, `${cancellationSubject}.`),
    };
  }

  // Subjects are plain text, not HTML — use the raw title.
  const refundNoun = args.isFullRefund ? 'refund' : 'partial refund';
  return {
    subject: `Your ${refundNoun} for ${args.event.title}`,
    html: wrapEmail(
      content,
      `Your ${refundNoun} of ${amountFormatted} for ${args.event.title} is confirmed.`,
    ),
  };
}
