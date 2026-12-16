import {Page, expect} from '@playwright/test';
import {ConvexTestingHelper} from 'convex-helpers/testing';
import {api} from '@convex/_generated/api';
import {pollUntil} from './async-control';

/**
 * Type for a sent email record from testEmails table.
 */
interface SentEmail {
  to: string;
  subject: string;
  html: string;
}

/**
 * Reads emails the backend captured into `testEmails` (IS_TEST deployments
 * capture every send instead of delivering it) and renders them in the page.
 */
export class EmailHarness {
  constructor(
    private page: Page,
    private convexHelper: ConvexTestingHelper,
  ) {}

  /**
   * Waits for the latest captured email for a recipient and renders its HTML
   * as the page content.
   */
  async navigateToLatestEmail(
    email: string,
    subjectRegex?: RegExp,
    options?: {timeoutMs?: number; pollIntervalMs?: number},
  ) {
    const timeoutMs = options?.timeoutMs ?? 45000;
    const pollIntervalMs = options?.pollIntervalMs ?? 1000;
    const html = await pollUntil({
      timeoutMs,
      intervalMs: pollIntervalMs,
      getValue: async () => {
        const emails = (await this.convexHelper.query(
          api.testing.email.getSentEmails,
          {
            to: email,
          },
        )) as SentEmail[];
        const matchedEmail = emails.find((e) =>
          subjectRegex ? subjectRegex.test(e.subject) : true,
        );

        if (!matchedEmail) {
          return null;
        }

        console.log(`Found email with subject: "${matchedEmail.subject}"`);
        return matchedEmail.html;
      },
    });

    if (!html) {
      throw new Error(
        `No email found for ${email} ${subjectRegex ? `matching ${subjectRegex} ` : ''}after ${timeoutMs}ms.`,
      );
    }

    await this.page.setContent(html, {waitUntil: 'domcontentloaded'});
  }

  /**
   * Verifies that the rendered email contains the given text.
   */
  async expectText(text: string | RegExp) {
    await expect(this.page.locator('body')).toContainText(text);
  }

  /**
   * Finds a link in the rendered email by its text (or, failing that, its
   * href), navigates to it, and returns the href.
   */
  async clickLink(regex: RegExp): Promise<string> {
    const href = await this.page.evaluate(
      ({source, flags}) => {
        const pattern = new RegExp(source, flags);
        const links = Array.from(
          document.querySelectorAll<HTMLAnchorElement>(
            'a[href]:not([href^="mailto:"])',
          ),
        );
        const matched =
          links.find((link) => pattern.test(link.textContent ?? '')) ??
          links.find((link) => pattern.test(link.getAttribute('href') ?? ''));
        return matched?.getAttribute('href') ?? null;
      },
      {source: regex.source, flags: regex.flags},
    );

    if (!href) {
      throw new Error(`No link found matching regex: ${regex}`);
    }

    console.log(`Navigating to link: ${href}`);
    await this.page.goto(href, {waitUntil: 'domcontentloaded'});
    return href;
  }
}
