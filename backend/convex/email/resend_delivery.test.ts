import {afterEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import {convexTest, restoreEnv, snapshotEnv} from '../setup.testing';
import {
  enqueueEmailDelivery,
  sendEmailDeliveryNow,
} from '../lib/email_delivery_wrapper';
import {resend} from '../lib/resend_component';

const ENV_KEYS = [
  'IS_TEST',
  'RESEND_API_KEY',
  'CONVEX_CLOUD_URL',
  'EMAIL_FROM',
  'EMAIL_REPLY_TO',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
] as const;

describe('Resend email delivery wrapper', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('captures test emails before contacting Resend', async () => {
    const originalIsTest = process.env.IS_TEST;
    process.env.IS_TEST = 'true';
    try {
      const t = convexTest();

      await t.run(async (ctx) => {
        await enqueueEmailDelivery(
          ctx,
          {
            to: 'capture@example.com',
            subject: 'Captured',
            html: '<p>captured</p>',
          },
          {
            source: 'auth',
            sourceId: 'test',
            recipient: 'capture@example.com',
          },
        );
      });

      const emails = await t.query(api.testing.email.getSentEmails, {
        to: 'capture@example.com',
      });
      expect(emails).toHaveLength(1);
      expect(emails[0].subject).toBe('Captured');
    } finally {
      if (originalIsTest === undefined) {
        delete process.env.IS_TEST;
      } else {
        process.env.IS_TEST = originalIsTest;
      }
    }
  });

  it('captures immediate test emails from action contexts before contacting Resend', async () => {
    const originalIsTest = process.env.IS_TEST;
    process.env.IS_TEST = 'true';
    try {
      const t = convexTest();

      await t.run(async (ctx) => {
        await sendEmailDeliveryNow(
          ctx,
          {
            to: 'action-capture@example.com',
            subject: 'Action Captured',
            html: '<p>captured from action context</p>',
          },
          {
            source: 'auth',
            sourceId: 'test',
            recipient: 'action-capture@example.com',
          },
        );
      });

      const emails = await t.query(api.testing.email.getSentEmails, {
        to: 'action-capture@example.com',
      });
      expect(emails).toHaveLength(1);
      expect(emails[0].subject).toBe('Action Captured');
    } finally {
      if (originalIsTest === undefined) {
        delete process.env.IS_TEST;
      } else {
        process.env.IS_TEST = originalIsTest;
      }
    }
  });

  it('does not capture queued emails when IS_TEST is set on a production-like deployment', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'true';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.EMAIL_FROM = 'tickets@example.com';
    try {
      const sendEmailSpy = vi
        .spyOn(resend, 'sendEmail')
        .mockResolvedValue(
          'component-email-id' as Awaited<ReturnType<typeof resend.sendEmail>>,
        );
      const t = convexTest();

      await t.run(async (ctx) => {
        await enqueueEmailDelivery(
          ctx,
          {
            to: 'queued-prod@example.com',
            subject: 'Queued production',
            html: '<p>queued production</p>',
          },
          {
            source: 'broadcast',
            sourceId: 'queued-prod',
            recipient: 'queued-prod@example.com',
          },
        );
      });

      const captured = await t.query(api.testing.email.getSentEmails, {
        to: 'queued-prod@example.com',
      });
      expect(captured).toHaveLength(0);
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      expect(sendEmailSpy.mock.calls[0]?.[1]).toMatchObject({
        from: 'Braket Tickets <tickets@example.com>',
        to: 'queued-prod@example.com',
        subject: 'Queued production',
        html: '<p>queued production</p>',
      });

      const deliveries = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveries').collect(),
      );
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({
        emailId: 'component-email-id',
        source: 'broadcast',
        sourceId: 'queued-prod',
        recipient: 'queued-prod@example.com',
        provider: 'resend',
      });
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('captures sanitized attachment metadata in test mode', async () => {
    const originalIsTest = process.env.IS_TEST;
    process.env.IS_TEST = 'true';
    try {
      const t = convexTest();

      await t.action(internal.email.resend_actions.send, {
        to: 'attachment@example.com',
        subject: 'Attachment',
        html: '<p>attachment</p>',
        attachments: [
          {
            filename: 'ticket.pdf',
            content: 'base64-pdf-content',
            contentType: 'application/pdf',
          },
          {
            filename: 'qrcode.png',
            content: 'base64-png-content',
            contentType: 'image/png',
            cid: 'qrcode',
          },
        ],
        source: 'ticket',
        sourceId: 'order-attachment',
        recipient: 'attachment@example.com',
      });

      const emails = await t.query(api.testing.email.getSentEmails, {
        to: 'attachment@example.com',
      });
      expect(emails).toHaveLength(1);
      expect(emails[0].attachments).toEqual([
        {
          filename: 'ticket.pdf',
          contentType: 'application/pdf',
          size: 'base64-pdf-content'.length,
        },
        {
          filename: 'qrcode.png',
          contentType: 'image/png',
          cid: 'qrcode',
          size: 'base64-png-content'.length,
        },
      ]);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env.IS_TEST;
      } else {
        process.env.IS_TEST = originalIsTest;
      }
    }
  });

  it('sends manual attachment payloads through Resend with cid mapped to contentId', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'false';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.EMAIL_FROM = 'tickets@example.com';
    process.env.EMAIL_REPLY_TO = 'support@example.com';
    try {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({id: 'resend-provider-id'}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        }),
      );
      const t = convexTest();

      await t.action(internal.email.resend_actions.send, {
        to: 'buyer@example.com',
        subject: 'Tickets',
        html: '<img src="cid:qrcode">',
        attachments: [
          {
            filename: 'ticket.pdf',
            content: 'pdf-base64',
            contentType: 'application/pdf',
          },
          {
            filename: 'qrcode.png',
            content: 'png-base64',
            contentType: 'image/png',
            cid: 'qrcode',
          },
        ],
        source: 'ticket',
        sourceId: 'order-manual',
        recipient: 'buyer@example.com',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, request] = fetchMock.mock.calls[0];
      const body = JSON.parse((request as RequestInit).body as string) as {
        attachments: Array<{
          filename: string;
          content: string;
          content_type: string;
          content_id?: string;
        }>;
        reply_to: string[];
      };
      expect(body.attachments).toEqual([
        {
          filename: 'ticket.pdf',
          content: 'pdf-base64',
          content_type: 'application/pdf',
        },
        {
          filename: 'qrcode.png',
          content: 'png-base64',
          content_type: 'image/png',
          content_id: 'qrcode',
        },
      ]);
      expect(body.reply_to).toEqual(['support@example.com']);

      const deliveries = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveries').collect(),
      );
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({
        source: 'ticket',
        sourceId: 'order-manual',
        recipient: 'buyer@example.com',
        provider: 'resend',
      });
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('does not capture manual sends when IS_TEST is set on a production-like deployment', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'true';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.EMAIL_FROM = 'tickets@example.com';
    try {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({id: 'resend-provider-id'}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        }),
      );
      const t = convexTest();

      await t.action(internal.email.resend_actions.send, {
        to: 'manual-prod@example.com',
        subject: 'Manual production',
        html: '<p>manual production</p>',
        source: 'ticket',
        sourceId: 'manual-prod',
        recipient: 'manual-prod@example.com',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const captured = await t.query(api.testing.email.getSentEmails, {
        to: 'manual-prod@example.com',
      });
      expect(captured).toHaveLength(0);

      const deliveries = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveries').collect(),
      );
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({
        source: 'ticket',
        sourceId: 'manual-prod',
        recipient: 'manual-prod@example.com',
        provider: 'resend',
      });
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('records a preview SMTP failure in non-production without Resend config', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'false';
    delete process.env.RESEND_API_KEY;
    delete process.env.CONVEX_CLOUD_URL;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    try {
      const t = convexTest();

      await expect(
        t.action(internal.email.resend_actions.send, {
          to: 'preview@example.com',
          subject: 'Preview',
          html: '<p>preview</p>',
          source: 'auth',
          sourceId: 'preview-failure',
          recipient: 'preview@example.com',
        }),
      ).rejects.toThrow(/SMTP_USER\/SMTP_PASS/);

      const failures = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        source: 'auth',
        sourceId: 'preview-failure',
        recipient: 'preview@example.com',
      });
      expect(failures[0].error).toContain('Preview SMTP failed');
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('records a config failure when production Resend config is missing', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'false';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    delete process.env.RESEND_API_KEY;
    try {
      const t = convexTest();

      await expect(
        t.action(internal.email.resend_actions.send, {
          to: 'critical@example.com',
          subject: 'Critical',
          html: '<p>critical</p>',
          source: 'auth',
          sourceId: 'missing-resend-config',
          recipient: 'critical@example.com',
        }),
      ).rejects.toThrow(/missing RESEND_API_KEY/);

      const failures = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        source: 'auth',
        sourceId: 'missing-resend-config',
        recipient: 'critical@example.com',
        error: 'Email delivery is not configured (missing RESEND_API_KEY)',
      });
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('records a missing sender config failure when EMAIL_FROM is unset', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'false';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    process.env.RESEND_API_KEY = 're_test_key';
    delete process.env.EMAIL_FROM;
    delete process.env.SMTP_FROM;
    try {
      const t = convexTest();

      await expect(
        t.action(internal.email.resend_actions.send, {
          to: 'critical@example.com',
          subject: 'Critical',
          html: '<p>critical</p>',
          source: 'auth',
          sourceId: 'missing-sender-config',
          recipient: 'critical@example.com',
        }),
      ).rejects.toThrow(/missing EMAIL_FROM/);

      const failures = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        source: 'auth',
        sourceId: 'missing-sender-config',
        recipient: 'critical@example.com',
        error: 'Email delivery is not configured (missing EMAIL_FROM)',
      });
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('retries a Resend 429 and an in-flight 409 with the same idempotency key', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'false';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.EMAIL_FROM = 'tickets@example.com';
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(
      (cb: TimerHandler) => {
        if (typeof cb === 'function') cb();
        return 0 as unknown as ReturnType<typeof setTimeout>;
      },
    );
    try {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              name: 'rate_limit_exceeded',
              message: 'Too many requests',
              statusCode: 429,
            }),
            {status: 429, headers: {'content-type': 'application/json'}},
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              name: 'concurrent_idempotent_requests',
              message: 'Another request is in progress',
              statusCode: 409,
            }),
            {status: 409, headers: {'content-type': 'application/json'}},
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({id: 'resend-retry-id'}), {
            status: 200,
            headers: {'content-type': 'application/json'},
          }),
        );
      const t = convexTest();

      await t.action(internal.email.resend_actions.send, {
        to: 'buyer@example.com',
        subject: 'Ticket',
        html: '<p>ticket</p>',
        source: 'ticket',
        sourceId: 'order-retry',
        recipient: 'buyer@example.com',
      });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      const idempotencyKeys = fetchMock.mock.calls.map(([, init]) => {
        const headers = new Headers((init as RequestInit | undefined)?.headers);
        return headers.get('idempotency-key');
      });
      expect(idempotencyKeys[0]).toBeTruthy();
      expect(new Set(idempotencyKeys).size).toBe(1);

      const deliveries = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveries').collect(),
      );
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({
        source: 'ticket',
        sourceId: 'order-retry',
        recipient: 'buyer@example.com',
        provider: 'resend',
      });

      const failures = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );
      expect(failures).toHaveLength(0);
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('fails fast on Resend 4xx validation errors without retrying and records failure', async () => {
    const env = snapshotEnv(ENV_KEYS);
    process.env.IS_TEST = 'false';
    process.env.CONVEX_CLOUD_URL = 'https://prod.example.convex.cloud';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.EMAIL_FROM = 'tickets@example.com';
    try {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            name: 'validation_error',
            message: 'Invalid recipient address',
            statusCode: 422,
          }),
          {status: 422, headers: {'content-type': 'application/json'}},
        ),
      );
      const t = convexTest();

      await expect(
        t.action(internal.email.resend_actions.send, {
          to: 'bad@example.com',
          subject: 'Ticket',
          html: '<p>ticket</p>',
          source: 'ticket',
          sourceId: 'order-422',
          recipient: 'bad@example.com',
        }),
      ).rejects.toThrow(/Invalid recipient address/);

      expect(fetchMock).toHaveBeenCalledTimes(1);

      const failures = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        source: 'ticket',
        sourceId: 'order-422',
        recipient: 'bad@example.com',
        error: 'Invalid recipient address',
      });
    } finally {
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('bridges terminal Resend provider events into emailDeliveryFailures', async () => {
    const t = convexTest();

    await t.run(async (ctx) => {
      await ctx.db.insert('emailDeliveries', {
        emailId: 'component-email-id',
        resendId: 'resend-email-id',
        source: 'ticket',
        sourceId: 'order-123',
        recipient: 'buyer@example.com',
        provider: 'resend',
        sentAt: Date.now(),
      });
    });

    // The Resend component invokes `handleEmailEvent` (wired via
    // `lib/resend_component.ts` `onEmailEvent`) for every event it processes,
    // passing the component's internal `id` (matches `emailDeliveries.emailId`)
    // and the raw provider `event` payload.
    await t.mutation(internal.email.resend.handleEmailEvent, {
      id: 'component-email-id',
      event: {
        type: 'email.bounced',
        created_at: new Date().toISOString(),
        data: {
          created_at: new Date().toISOString(),
          email_id: 'resend-email-id',
          from: 'tickets@braket.gay',
          to: 'buyer@example.com',
          subject: 'Ticket',
          bounce: {
            type: 'hard',
            subType: 'general',
            message: 'mailbox unavailable',
          },
        },
      },
    });

    const failures = await t.run(async (ctx) =>
      ctx.db.query('emailDeliveryFailures').collect(),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      source: 'ticket',
      sourceId: 'order-123',
      recipient: 'buyer@example.com',
      error: 'mailbox unavailable',
    });
  });
});
