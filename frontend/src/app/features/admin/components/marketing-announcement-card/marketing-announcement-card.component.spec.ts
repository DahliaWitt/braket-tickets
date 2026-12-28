import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {vi, describe, it, expect, beforeEach, afterEach} from 'vitest';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {toast} from 'ngx-sonner';
import {BraAlertDialogComponentHarness} from '@ui/components/composites/alert-dialog/alert-dialog.component.harness';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {MarketingAnnouncementCardComponent} from './marketing-announcement-card.component';
import {MarketingAnnouncementCardHarness} from './marketing-announcement-card.component.harness';
import {functionReferenceMatches} from '@/testing/convex-reference-matchers';
import {createDeferred} from '@/testing/deferred';

function toExpectedDateValue(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toExpectedTimeValue(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

describe('MarketingAnnouncementCardComponent', () => {
  let fixture: ComponentFixture<MarketingAnnouncementCardComponent>;
  let component: MarketingAnnouncementCardComponent;
  let harness: MarketingAnnouncementCardHarness;
  let convexMock: MockConvexClient;
  let marketingStatus: {
    _id: Id<'eventMarketingEmails'>;
    status: 'scheduled' | 'sending' | 'sent' | 'partial' | 'cancelled';
    scheduledFor: number;
    recipientCount?: number;
    failedBatchCount?: number;
    lastFailureError?: string;
    sentAt?: number;
    totalClickCount: number;
    totalOpenCount: number;
    uniqueClickCount: number;
    uniqueOpenCount: number;
  } | null;
  let recipientCount: {
    count: number;
    cappedAt500: boolean;
    directCount: number;
    trustLinkedCount: number;
    totalCount: number;
  };
  let hasOutgoingTrustLinks: boolean;
  let announcementStatusQuery: () => Promise<typeof marketingStatus>;
  let recipientCountQuery: (args: unknown) => Promise<typeof recipientCount>;

  const createComponent = async ({
    waitForStable = true,
    createHarness = true,
  }: {
    waitForStable?: boolean;
    createHarness?: boolean;
  } = {}) => {
    convexMock = createMockConvexClient();
    const onUpdate = vi.fn(
      (queryRef: unknown, _args: unknown, onData: (value: unknown) => void) => {
        // injectQueries only registers the subscription in its internal map
        // AFTER convex.onUpdate returns, and its settle callback drops any
        // emission that arrives before that. Emit asynchronously (microtask)
        // so onData runs once the subscription is live.
        if (
          functionReferenceMatches(
            queryRef,
            api.marketing.emails.getAnnouncementStatus,
          )
        ) {
          void announcementStatusQuery().then((value) => onData(value));
        } else if (
          functionReferenceMatches(
            queryRef,
            api.communities.trust_links.hasOutgoing,
          )
        ) {
          void Promise.resolve().then(() => onData(hasOutgoingTrustLinks));
        }
        return () => undefined;
      },
    );
    const action = vi.fn((actionRef: unknown, args: unknown) => {
      if (
        functionReferenceMatches(
          actionRef,
          api.marketing.emails.getRecipientCount,
        )
      ) {
        return recipientCountQuery(args);
      }
      return Promise.resolve(undefined);
    });
    convexMock.onUpdate = onUpdate;
    convexMock.client.onUpdate = onUpdate;
    convexMock.action = action;
    convexMock.client.action = action;
    convexMock.mutation.mockResolvedValue('record-1');
    convexMock.client.mutation = convexMock.mutation;

    await TestBed.configureTestingModule({
      imports: [MarketingAnnouncementCardComponent],
      providers: [{provide: CONVEX, useValue: convexMock}],
    }).compileComponents();

    fixture = TestBed.createComponent(MarketingAnnouncementCardComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('eventId', 'event1');
    fixture.componentRef.setInput('organizerId', 'organizer1');
    await fixture.whenStable();

    if (waitForStable) {
      await fixture.whenStable();
    }

    if (createHarness) {
      harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        MarketingAnnouncementCardHarness,
      );
    }
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');
    marketingStatus = null;
    recipientCount = {
      count: 7,
      cappedAt500: false,
      directCount: 7,
      trustLinkedCount: 0,
      totalCount: 7,
    };
    hasOutgoingTrustLinks = false;
    announcementStatusQuery = () => Promise.resolve(marketingStatus);
    recipientCountQuery = () => Promise.resolve(recipientCount);
  });

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  it('shows the empty state when no announcement exists', async () => {
    await createComponent();

    expect(await harness.getEmptyText()).toMatch(/no marketing announcement/i);
  });

  it('labels the schedule date and time inputs', async () => {
    await createComponent();

    expect(await harness.getScheduleDateLabelText()).toBe('send date');
    expect(await harness.getScheduleTimeLabelText()).toBe('send time');
    expect(await harness.isScheduleDateLabelAssociated()).toBe(true);
    expect(await harness.isScheduleTimeLabelAssociated()).toBe(true);
  });

  it('keeps management actions hidden while announcement status is loading', async () => {
    const deferred = createDeferred<typeof marketingStatus>();
    announcementStatusQuery = () => deferred.promise;

    await createComponent({waitForStable: false, createHarness: false});

    expect(component.hasResolvedAnnouncementStatus()).toBe(false);
    expect(component.canManageAnnouncement()).toBe(false);

    deferred.resolve(null);
  });

  it('shows scheduled announcement details and pre-fills the reschedule form', async () => {
    const scheduledForDate = new Date(Date.now() + 2 * 60 * 60 * 1000);
    scheduledForDate.setSeconds(0, 0);
    marketingStatus = {
      _id: 'marketing1' as Id<'eventMarketingEmails'>,
      status: 'scheduled',
      scheduledFor: scheduledForDate.getTime(),
      totalClickCount: 0,
      totalOpenCount: 0,
      uniqueClickCount: 0,
      uniqueOpenCount: 0,
    };

    await createComponent();

    expect(await harness.getStatusText()).toContain('Scheduled');
    expect(await harness.hasCancelButton()).toBe(true);
    expect(await harness.getScheduleDateValue()).toBe(
      toExpectedDateValue(scheduledForDate.getTime()),
    );
    expect(await harness.getScheduleTimeValue()).toBe(
      toExpectedTimeValue(scheduledForDate.getTime()),
    );
  });

  it('reschedules using the existing scheduled time until the admin edits it', async () => {
    const scheduledForDate = new Date(Date.now() + 2 * 60 * 60 * 1000);
    scheduledForDate.setSeconds(0, 0);
    marketingStatus = {
      _id: 'marketing1' as Id<'eventMarketingEmails'>,
      status: 'scheduled',
      scheduledFor: scheduledForDate.getTime(),
      totalClickCount: 0,
      totalOpenCount: 0,
      uniqueClickCount: 0,
      uniqueOpenCount: 0,
    };

    await createComponent();
    await harness.clickScheduleSubmit();

    expect(convexMock.mutation).toHaveBeenCalledWith(
      api.marketing.emails.scheduleAnnouncement,
      {
        eventId: 'event1',
        scheduledFor: scheduledForDate.getTime(),
        audienceScope: 'community',
      },
      expect.anything(),
    );
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/rescheduled/i),
    );
  });

  it('does not expose management actions after an announcement has already been sent', async () => {
    marketingStatus = {
      _id: 'marketing1' as Id<'eventMarketingEmails'>,
      status: 'sent',
      scheduledFor: Date.now() - 5 * 60_000,
      recipientCount: 7,
      sentAt: Date.now() - 60_000,
      totalClickCount: 2,
      totalOpenCount: 4,
      uniqueClickCount: 1,
      uniqueOpenCount: 3,
    };

    await createComponent();

    expect(await harness.getStatusText()).toContain('Sent');
    const trackingText = (await harness.getTrackingText())
      ?.replace(/\s+/g, ' ')
      .trim();
    expect(trackingText).toContain('Opens 3 / 7 · 4 total');
    expect(trackingText).toContain('Clicks 1 / 7 · 2 total');
    expect(await harness.getTrackingDisclaimerText()).toMatch(/directional/i);
    expect(await harness.hasScheduleForm()).toBe(false);
    expect(await harness.hasQueueNowButton()).toBe(false);
  });

  it('surfaces partial sends visibly with failed batch count and hides resend controls', async () => {
    marketingStatus = {
      _id: 'marketing-partial' as Id<'eventMarketingEmails'>,
      status: 'partial',
      scheduledFor: Date.now() - 5 * 60_000,
      recipientCount: 150,
      failedBatchCount: 1,
      lastFailureError: 'Simulated batch 1 failure',
      sentAt: Date.now() - 60_000,
      totalClickCount: 0,
      totalOpenCount: 0,
      uniqueClickCount: 0,
      uniqueOpenCount: 0,
    };

    await createComponent();

    expect(await harness.getStatusText()).toContain('Partially sent');
    expect(await harness.getPartialNoticeText()).toContain(
      'Sent to 150 recipients, but 1 batch failed',
    );
    expect(await harness.hasScheduleForm()).toBe(false);
    expect(await harness.hasQueueNowButton()).toBe(false);
  });

  it('queues an announcement immediately', async () => {
    await createComponent();
    await component.queueNow();

    const mutationCalls = convexMock.mutation.mock.calls as unknown[][];
    const firstCall = mutationCalls[0];
    expect(
      functionReferenceMatches(
        firstCall?.[0],
        api.marketing.emails.scheduleAnnouncement,
      ),
    ).toBe(true);

    const callArgs: unknown = firstCall?.[1];
    if (!callArgs || typeof callArgs !== 'object') {
      throw new Error('Expected scheduleAnnouncement call args');
    }

    const eventId: unknown = Reflect.get(callArgs, 'eventId');
    const scheduledFor: unknown = Reflect.get(callArgs, 'scheduledFor');
    const audienceScope: unknown = Reflect.get(callArgs, 'audienceScope');
    expect(eventId).toBe('event1');
    expect(typeof scheduledFor).toBe('number');
    expect(audienceScope).toBe('community');
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/queued/i),
    );
  });

  it('cancels a scheduled announcement', async () => {
    marketingStatus = {
      _id: 'marketing1' as Id<'eventMarketingEmails'>,
      status: 'scheduled',
      scheduledFor: Date.now() + 2 * 60 * 60 * 1000,
      totalClickCount: 0,
      totalOpenCount: 0,
      uniqueClickCount: 0,
      uniqueOpenCount: 0,
    };

    await createComponent();
    await component.cancelScheduledAnnouncement();

    expect(convexMock.mutation).toHaveBeenCalledWith(
      api.marketing.emails.cancelAnnouncement,
      {
        eventMarketingEmailId: 'marketing1',
      },
      expect.anything(),
    );
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/cancelled/i),
    );
  });

  describe('audience scope', () => {
    it('hides the audience scope fieldset when no trust links exist', async () => {
      hasOutgoingTrustLinks = false;
      await createComponent();
      expect(await harness.hasAudienceScopeFieldset()).toBe(false);
    });

    it('shows the audience scope fieldset when trust links exist', async () => {
      hasOutgoingTrustLinks = true;
      await createComponent();
      expect(await harness.hasAudienceScopeFieldset()).toBe(true);
      expect(await harness.isCommunityRadioChecked()).toBe(true);
      expect(await harness.isCommunityAndTrustedRadioChecked()).toBe(false);
    });

    it('passes community_and_trusted audienceScope to scheduleAnnouncement when selected', async () => {
      hasOutgoingTrustLinks = true;
      recipientCount = {
        count: 10,
        cappedAt500: false,
        directCount: 8,
        trustLinkedCount: 2,
        totalCount: 10,
      };

      await createComponent();
      component.audienceScope.set('community_and_trusted');
      await fixture.whenStable();
      await component.queueNow();

      const mutationCalls = convexMock.mutation.mock.calls as unknown[][];
      const firstCall = mutationCalls[0];
      const callArgs: unknown = firstCall?.[1];
      if (!callArgs || typeof callArgs !== 'object') {
        throw new Error('Expected scheduleAnnouncement call args');
      }
      const audienceScope: unknown = Reflect.get(callArgs, 'audienceScope');
      expect(audienceScope).toBe('community_and_trusted');
    });

    it('shows recipient breakdown when scope is community_and_trusted and trustLinkedCount > 0', async () => {
      hasOutgoingTrustLinks = true;
      recipientCount = {
        count: 10,
        cappedAt500: false,
        directCount: 8,
        trustLinkedCount: 2,
        totalCount: 10,
      };

      await createComponent();
      component.audienceScope.set('community_and_trusted');
      await fixture.whenStable();

      const breakdownText = await harness.getRecipientBreakdownText();
      expect(breakdownText).toContain('8 from your community');
      expect(breakdownText).toContain('2 via trusted communities');
    });

    it('does not show recipient breakdown when scope is community', async () => {
      hasOutgoingTrustLinks = true;
      recipientCount = {
        count: 10,
        cappedAt500: false,
        directCount: 8,
        trustLinkedCount: 2,
        totalCount: 10,
      };

      await createComponent();
      // Default scope is 'community'
      expect(await harness.getRecipientBreakdownText()).toBeNull();
    });

    async function selectLargeAudience() {
      hasOutgoingTrustLinks = true;
      recipientCount = {
        count: 50,
        cappedAt500: false,
        directCount: 40,
        trustLinkedCount: 10,
        totalCount: 50,
      };

      await createComponent();
      await harness.clickCommunityAndTrustedRadio();
      return TestbedHarnessEnvironment.documentRootLoader(fixture);
    }

    it('queues once after confirmation even if the admin retries while waiting', async () => {
      const loader = await selectLargeAudience();
      const request = createDeferred<string>();
      convexMock.mutation.mockReturnValue(request.promise);

      const queued = component.queueNow();
      await component.scheduleForLater();
      const dialogs = await loader.getAllHarnesses(
        BraAlertDialogComponentHarness,
      );
      expect(dialogs).toHaveLength(1);
      const [dialog] = dialogs;
      expect(convexMock.mutation).not.toHaveBeenCalled();

      const confirmedAt = Date.now() + 30_000;
      vi.spyOn(Date, 'now').mockReturnValue(confirmedAt);
      await dialog.clickOk();
      await component.queueNow();
      request.resolve('record-1');
      await queued;

      expect(convexMock.mutation).toHaveBeenCalledTimes(1);
      expect(convexMock.mutation).toHaveBeenCalledWith(
        api.marketing.emails.scheduleAnnouncement,
        {
          eventId: 'event1',
          scheduledFor: confirmedAt + 61_000,
          audienceScope: 'community_and_trusted',
        },
        expect.anything(),
      );
    });

    it('cancels without scheduling and allows another attempt', async () => {
      const loader = await selectLargeAudience();
      const pending = component.scheduleForLater();
      const dialog = await loader.getHarness(BraAlertDialogComponentHarness);
      await dialog.clickCancel();
      await pending;
      expect(convexMock.mutation).not.toHaveBeenCalled();

      component.audienceScope.set('community');
      await fixture.whenStable();
      await component.queueNow();
      expect(convexMock.mutation).toHaveBeenCalledTimes(1);
    });

    it('schedules the original time and audience after confirmation', async () => {
      const loader = await selectLargeAudience();
      const date = new Date(Date.now() + 86_400_000);
      date.setHours(13, 30, 0, 0);
      component.scheduledDate.set(date);
      component.scheduledTime.set('13:30');
      const pending = component.scheduleForLater();
      const dialog = await loader.getHarness(BraAlertDialogComponentHarness);
      component.scheduledTime.set('14:00');
      component.audienceScope.set('community');
      await dialog.clickOk();
      await pending;

      expect(convexMock.mutation).toHaveBeenCalledTimes(1);
      expect(convexMock.mutation).toHaveBeenCalledWith(
        api.marketing.emails.scheduleAnnouncement,
        {
          eventId: 'event1',
          scheduledFor: date.getTime(),
          audienceScope: 'community_and_trusted',
        },
        expect.anything(),
      );
    });

    it('blocks queueing and scheduling while the new audience count is still loading and confirms using the loaded count', async () => {
      hasOutgoingTrustLinks = true;
      const trustedCountDeferred = createDeferred<typeof recipientCount>();
      recipientCountQuery = (args: unknown) => {
        const scope: unknown =
          args && typeof args === 'object'
            ? Reflect.get(args, 'audienceScope')
            : undefined;
        if (scope === 'community_and_trusted') {
          return trustedCountDeferred.promise;
        }
        return Promise.resolve({
          count: 7,
          cappedAt500: false,
          directCount: 7,
          trustLinkedCount: 0,
          totalCount: 7,
        });
      };

      await createComponent();
      expect(await harness.isQueueNowButtonDisabled()).toBe(false);
      expect(await harness.isScheduleButtonDisabled()).toBe(false);

      // Switch audience while the new count action has not resolved.
      component.audienceScope.set('community_and_trusted');
      expect(component.isQueueNowDisabled()).toBe(true);
      expect(component.isScheduleDisabled()).toBe(true);
      await component.queueNow();
      await component.scheduleForLater();
      expect(convexMock.mutation).not.toHaveBeenCalled();

      await fixture.whenStable();
      expect(await harness.isQueueNowButtonDisabled()).toBe(true);
      expect(await harness.isScheduleButtonDisabled()).toBe(true);
      await component.queueNow();
      await component.scheduleForLater();
      expect(convexMock.mutation).not.toHaveBeenCalled();

      // Once the new audience count resolves, confirmation uses that count.
      trustedCountDeferred.resolve({
        count: 60,
        cappedAt500: false,
        directCount: 10,
        trustLinkedCount: 50,
        totalCount: 60,
      });
      await fixture.whenStable();
      expect(await harness.isQueueNowButtonDisabled()).toBe(false);

      const loader = TestbedHarnessEnvironment.documentRootLoader(fixture);
      const pending = component.queueNow();
      const dialog = await loader.getHarness(BraAlertDialogComponentHarness);
      expect(await dialog.getDescriptionText()).toContain('60');
      expect(await dialog.getDescriptionText()).toContain('10');
      expect(await dialog.getDescriptionText()).toContain('50');
      await dialog.clickOk();
      await pending;
      expect(convexMock.mutation).toHaveBeenCalledTimes(1);
    });

    it('explains a recipient-count failure and lets the admin retry', async () => {
      let attempt = 0;
      recipientCountQuery = () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Network down'));
        }
        return Promise.resolve({
          count: 12,
          cappedAt500: false,
          directCount: 12,
          trustLinkedCount: 0,
          totalCount: 12,
        });
      };

      await createComponent();
      expect(await harness.isQueueNowButtonDisabled()).toBe(true);
      expect(await harness.isScheduleButtonDisabled()).toBe(true);
      expect(await harness.getRecipientErrorText()).toMatch(
        /recipient count|marketing audience/i,
      );

      await harness.clickRecipientRetry();
      await fixture.whenStable();
      expect(await harness.getRecipientErrorText()).toBeNull();
      expect(await harness.isQueueNowButtonDisabled()).toBe(false);
    });
  });
});
