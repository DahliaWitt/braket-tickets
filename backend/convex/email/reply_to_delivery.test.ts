import {afterEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {ActionCtx} from '../_generated/server';
import {
  convexTest,
  finishAllScheduledFunctions,
  restoreEnv,
  snapshotEnv,
} from '../setup.testing';
import {
  enqueueEmailDelivery,
  sendEmailDeliveryNow,
} from '../lib/email_delivery_wrapper';
import {resend} from '../lib/resend_component';

/**
 * Reply-To routing through every provider path: the Resend component queue,
 * the manual Resend action (critical and attachment mail), the Gmail SMTP
 * fallback, Ethereal preview SMTP, and IS_TEST capture. Each path must send
 * a valid community address as given, fall back to the platform address for
 * anything else, and send exactly today's platform Reply-To when the caller
 * passes none.
 */

const {sendMailMock} = vi.hoisted(() => ({sendMailMock: vi.fn()}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({sendMail: sendMailMock}),
  },
}));

const ENV_KEYS = [
  'IS_TEST',
  'CONVEX_CLOUD_URL',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'EMAIL_REPLY_TO',
  'SMTP_REPLY_TO',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
] as const;

const PLATFORM = 'contact@braket.example';
const COMMUNITY = 'hello@community.example';
const HEADER_INJECTION = `${COMMUNITY}\r\nBcc: victim@evil.example`;

/**
 * [caller replyTo, Reply-To the provider must send]. The undefined row is
 * the backward-compatibility contract: callers that pass nothing keep the
 * platform address exactly as before.
 */
const ROUTING_CASES: Array<[string, string | undefined, string]> = [
  ['a valid community address', COMMUNITY, COMMUNITY],
  ['no address', undefined, PLATFORM],
  ['a header-injection attempt', HEADER_INJECTION, PLATFORM],
  ['an address list', `${COMMUNITY}, victim@evil.example`, PLATFORM],
  ['a display-name form', `Community <${COMMUNITY}>`, PLATFORM],
  ['an empty string', '', PLATFORM],
];

function useProductionEnv() {
  process.env['IS_TEST'] = 'false';
  process.env['CONVEX_CLOUD_URL'] = 'https://prod.example.convex.cloud';
  process.env['RESEND_API_KEY'] = 're_test_key';
  process.env['EMAIL_FROM'] = 'tickets@braket.example';
  process.env['EMAIL_REPLY_TO'] = PLATFORM;
  delete process.env['SMTP_REPLY_TO'];
}

function usePreviewEnv() {
  delete process.env['IS_TEST'];
  delete process.env['CONVEX_CLOUD_URL'];
  process.env['SMTP_USER'] = 'ethereal-user@ethereal.email';
  process.env['SMTP_PASS'] = 'ethereal-pass';
  process.env['EMAIL_FROM'] = 'tickets@braket.example';
  process.env['EMAIL_REPLY_TO'] = PLATFORM;
  delete process.env['SMTP_REPLY_TO'];
}

function mockResendApi(status = 200) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      new Response(
        JSON.stringify(
          status === 200 ? {id: 'resend-provider-id'} : {message: 'down'},
        ),
        {status, headers: {'content-type': 'application/json'}},
      ),
    );
}

function resendRequestReplyTo(
  fetchMock: ReturnType<typeof mockResendApi>,
): unknown {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [, request] = fetchMock.mock.calls[0];
  const body = JSON.parse((request as RequestInit).body as string) as {
    reply_to?: unknown;
  };
  return body.reply_to;
}

const basePayload = {
  to: 'member@example.com',
  subject: 'From your community',
  html: '<p>hi</p>',
};

const baseMetadata = {
  source: 'broadcast' as const,
  sourceId: 'broadcast-1',
  recipient: 'member@example.com',
};

describe('Reply-To routing across provider paths', () => {
  afterEach(() => {
    sendMailMock.mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('queued Resend component send (non-critical, no attachments)', () => {
    it.each(ROUTING_CASES)('with %s', async (_label, replyTo, expected) => {
      const env = snapshotEnv(ENV_KEYS);
      useProductionEnv();
      try {
        const sendEmailSpy = vi
          .spyOn(resend, 'sendEmail')
          .mockResolvedValue(
            'component-email-id' as Awaited<
              ReturnType<typeof resend.sendEmail>
            >,
          );
        const t = convexTest();

        await t.run(async (ctx) => {
          await enqueueEmailDelivery(
            ctx,
            {...basePayload, ...(replyTo !== undefined ? {replyTo} : {})},
            baseMetadata,
          );
        });

        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy.mock.calls[0][1]).toMatchObject({
          replyTo: [expected],
        });
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });

    it('sends no Reply-To when neither the caller nor the deployment sets one', async () => {
      const env = snapshotEnv(ENV_KEYS);
      useProductionEnv();
      delete process.env['EMAIL_REPLY_TO'];
      try {
        const sendEmailSpy = vi
          .spyOn(resend, 'sendEmail')
          .mockResolvedValue(
            'component-email-id' as Awaited<
              ReturnType<typeof resend.sendEmail>
            >,
          );
        const t = convexTest();

        await t.run(async (ctx) => {
          await enqueueEmailDelivery(
            ctx,
            {...basePayload, replyTo: 'not an address'},
            baseMetadata,
          );
        });

        // sendEmail is overloaded; the spy types the call as the last
        // overload, so read the options object through a narrow cast.
        const options = sendEmailSpy.mock.calls[0][1] as unknown as {
          replyTo?: string[];
        };
        expect(options.replyTo).toBeUndefined();
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });
  });

  describe('manual Resend action (critical or attachment mail)', () => {
    it.each(ROUTING_CASES)('with %s', async (_label, replyTo, expected) => {
      const env = snapshotEnv(ENV_KEYS);
      useProductionEnv();
      try {
        const fetchMock = mockResendApi();
        const t = convexTest();

        await t.action(internal.email.resend_actions.send, {
          ...basePayload,
          ...(replyTo !== undefined ? {replyTo} : {}),
          ...baseMetadata,
          critical: true,
        });

        expect(resendRequestReplyTo(fetchMock)).toEqual([expected]);
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });

    it('keeps the community Reply-To when a queued critical send runs through the scheduler', async () => {
      const env = snapshotEnv(ENV_KEYS);
      vi.useFakeTimers();
      useProductionEnv();
      try {
        const fetchMock = mockResendApi();
        const t = convexTest();

        await t.run(async (ctx) => {
          await enqueueEmailDelivery(
            ctx,
            {...basePayload, replyTo: COMMUNITY},
            {...baseMetadata, critical: true},
          );
        });
        await finishAllScheduledFunctions(t);

        expect(resendRequestReplyTo(fetchMock)).toEqual([COMMUNITY]);
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });

    it('keeps the community Reply-To on immediate action-context sends', async () => {
      const env = snapshotEnv(ENV_KEYS);
      useProductionEnv();
      try {
        const fetchMock = mockResendApi();
        const t = convexTest();

        await sendEmailDeliveryNow(
          {
            runAction: t.action.bind(t),
            runMutation: t.mutation.bind(t),
          } as unknown as Pick<ActionCtx, 'runAction' | 'runMutation'>,
          {...basePayload, replyTo: COMMUNITY},
          {...baseMetadata, critical: true},
        );

        expect(resendRequestReplyTo(fetchMock)).toEqual([COMMUNITY]);
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });
  });

  describe('Gmail SMTP fallback after a Resend transient failure', () => {
    it.each(ROUTING_CASES)('with %s', async (_label, replyTo, expected) => {
      const env = snapshotEnv(ENV_KEYS);
      useProductionEnv();
      process.env['SMTP_USER'] = 'fallback@braket.example';
      process.env['SMTP_PASS'] = 'fallback-pass';
      sendMailMock.mockResolvedValue({messageId: 'fallback-message-id'});
      try {
        mockResendApi(500);
        const t = convexTest();

        await t.action(internal.email.resend_actions.send, {
          ...basePayload,
          ...(replyTo !== undefined ? {replyTo} : {}),
          ...baseMetadata,
          critical: true,
        });

        expect(sendMailMock).toHaveBeenCalledTimes(1);
        expect(sendMailMock.mock.calls[0][0]).toMatchObject({
          to: basePayload.to,
          replyTo: expected,
        });
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });
  });

  describe('Ethereal preview SMTP', () => {
    it.each(ROUTING_CASES)(
      'queued with %s',
      async (_label, replyTo, expected) => {
        const env = snapshotEnv(ENV_KEYS);
        vi.useFakeTimers();
        usePreviewEnv();
        sendMailMock.mockResolvedValue({messageId: 'ethereal-message-id'});
        try {
          const t = convexTest();

          await t.run(async (ctx) => {
            await enqueueEmailDelivery(
              ctx,
              {...basePayload, ...(replyTo !== undefined ? {replyTo} : {})},
              baseMetadata,
            );
          });
          await finishAllScheduledFunctions(t);

          expect(sendMailMock).toHaveBeenCalledTimes(1);
          expect(sendMailMock.mock.calls[0][0]).toMatchObject({
            replyTo: expected,
          });
        } finally {
          restoreEnv(ENV_KEYS, env);
        }
      },
    );
  });

  describe('IS_TEST capture records the resolved Reply-To', () => {
    it.each(ROUTING_CASES)(
      'queued with %s',
      async (_label, replyTo, expected) => {
        const env = snapshotEnv(ENV_KEYS);
        process.env['IS_TEST'] = 'true';
        delete process.env['CONVEX_CLOUD_URL'];
        process.env['EMAIL_REPLY_TO'] = PLATFORM;
        try {
          const t = convexTest();
          await t.run(async (ctx) => {
            await enqueueEmailDelivery(
              ctx,
              {...basePayload, ...(replyTo !== undefined ? {replyTo} : {})},
              baseMetadata,
            );
          });

          const captured = await t.query(api.testing.email.getSentEmails, {
            to: basePayload.to,
          });
          expect(captured).toHaveLength(1);
          expect(captured[0]?.replyTo).toBe(expected);
        } finally {
          restoreEnv(ENV_KEYS, env);
        }
      },
    );

    it('records the resolved Reply-To from the manual Resend action', async () => {
      const env = snapshotEnv(ENV_KEYS);
      process.env['IS_TEST'] = 'true';
      delete process.env['CONVEX_CLOUD_URL'];
      process.env['EMAIL_REPLY_TO'] = PLATFORM;
      try {
        const t = convexTest();
        await t.action(internal.email.resend_actions.send, {
          ...basePayload,
          replyTo: HEADER_INJECTION,
          ...baseMetadata,
          critical: true,
        });

        const captured = await t.query(api.testing.email.getSentEmails, {
          to: basePayload.to,
        });
        expect(captured).toHaveLength(1);
        expect(captured[0]?.replyTo).toBe(PLATFORM);
      } finally {
        restoreEnv(ENV_KEYS, env);
      }
    });
  });
});
