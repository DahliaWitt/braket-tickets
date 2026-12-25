import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {toast} from 'ngx-sonner';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {signal} from '@angular/core';
import {EventDetailsComponent} from './event-details.component';
import {
  ActivatedRoute,
  convertToParamMap,
  Router,
  type ParamMap,
  type UrlTree,
} from '@angular/router';
import {CommunitiesService} from '@/core/services/communities.service';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {STRIPE_CONFIG} from '@/app.tokens';
import {of, BehaviorSubject, type Observable} from 'rxjs';
import {type EventDetail} from '@/core/models/event.types';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting} from '@angular/common/http/testing';
import {AuthService} from '@/core/services/auth.service';
import {CONVEX} from 'convex-angular';
import {ConvexError} from 'convex/values';
import {PaymentService} from '@/features/tickets/services/payment.service';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {type Community} from '@/core/services/communities.service';
import {BraDarkMode, EDarkModes} from '@ui/services/dark-mode';
import {vi, type Mock} from 'vitest';
import {type Id} from '@convex/_generated/dataModel';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {EventDetailsHarness} from './event-details.component.harness';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {createDeferred} from '@/testing/deferred';
import {CheckoutSidebarHarness} from '../../components/checkout-sidebar/checkout-sidebar.component.harness';
import {
  ContactCommunityDialogComponent,
  type ContactCommunityDialogData,
} from './contact-community-dialog.component';

// convex-angular's injectQueries registers its per-key staleness guard AFTER
// `onUpdate()` returns, so any mock that invokes the data callback synchronously
// inside `onUpdate` has that first emission rejected. Real ConvexReactClient
// never emits synchronously from `onUpdate`; mirror that contract by deferring
// the initial emission to a microtask so the subscription is registered first.
const emitAsync = (onData: (data: unknown) => void, value: unknown): void => {
  queueMicrotask(() => onData(value));
};

interface MockAuthServiceForEventDetails {
  user: () => {_id: string; name: string} | null;
  userRole: () => string;
  isAuthenticated: () => boolean;
  email: () => string | null;
  getFileUrl: () => string;
  logout: Mock;
}

interface AvailabilityForEventDetails {
  totalTickets: number;
  soldCount: number;
  remainingTickets: number;
  ticketSalesStatus: 'active' | 'scheduled' | 'paused' | 'ended' | null;
  isSoldOut: boolean;
  soldOutTierIds?: string[];
  tierRemaining?: Record<string, number>;
  userTicketCount: number;
  resaleAvailable?: number;
  resaleTierIds?: string[];
  lockedTierIds?: string[];
  resaleEnabled?: boolean;
  isSubscribedToResaleNotifications?: boolean;
  latestPaidOrder?: {
    orderId: Id<'ticket_orders'>;
    quantity: number;
    completedAt: number;
  };
  purchaseAccess: {
    allowed: boolean;
    source?: 'open_access' | 'direct' | 'shared';
    viaOrganizerId?: Id<'organizers'>;
  };
}

interface MockPaymentServiceForEventDetails {
  startPrimaryCheckoutSession: Mock<
    (
      eventId: string,
      quantity: number,
      tier: string,
      totalAmount: number,
      checkoutTheme: 'light' | 'dark',
      acknowledgedPaidOrderId?: Id<'ticket_orders'>,
    ) => Promise<{
      orderId: string;
      stripeCheckoutSessionId: string;
      clientSecret: string;
      connectedAccountId: string | null;
    }>
  >;
  startGuestCheckoutSession: Mock<
    (
      eventId: string,
      quantity: number,
      tier: string,
      totalAmount: number,
      sessionToken: string,
      checkoutTheme: 'light' | 'dark',
      termsAccepted?: boolean,
      acknowledgedPaidOrderId?: Id<'ticket_orders'>,
    ) => Promise<{
      orderId: string;
      stripeCheckoutSessionId: string;
      clientSecret: string;
      connectedAccountId: string | null;
    }>
  >;
  startResaleCheckoutSession: Mock<
    (
      eventId: string,
      tier: string,
      totalAmount: number,
      checkoutTheme: 'light' | 'dark',
      acknowledgedPaidOrderId?: Id<'ticket_orders'>,
    ) => Promise<{
      orderId: string;
      stripeCheckoutSessionId: string;
      clientSecret: string;
      connectedAccountId: string | null;
    }>
  >;
  syncCheckoutSession: Mock<
    () => Promise<{state: 'completed' | 'released' | 'open'}>
  >;
  getCheckoutStatus: Mock<
    () => Promise<{state: 'completed' | 'released' | 'open'}>
  >;
  initiateGuestSession: Mock<() => Promise<{sessionToken: string}>>;
  rememberGuestSessionToken: Mock;
  triggerRefresh: Mock;
  claimFreeTicket: Mock<
    (
      eventId: string,
      quantity: number,
      tier: string,
    ) => Promise<{success: boolean}>
  >;
}

interface MockResaleServiceForEventDetails {
  subscribeToResaleNotifications: Mock<() => Promise<string>>;
  listTicketForResale: Mock<() => Promise<string>>;
  cancelResaleListing: Mock<() => Promise<void>>;
  getMyResaleListings: Mock<
    () => Promise<{_id: string; ticketId: string; status: string}[]>
  >;
}

interface MockApplicationsServiceForEventDetails {
  getMyApplication: Mock<() => Promise<{status: string}>>;
  getMyApplicationForOrganizer: Mock<
    (organizerId: Id<'organizers'>) => Promise<{status: string} | null>
  >;
}

interface MockRouterForEventDetails {
  url: string;
  navigate: Mock;
  createUrlTree: Mock<() => UrlTree>;
  parseUrl: Mock<() => {queryParams: Record<string, string>}>;
  serializeUrl: Mock<() => string>;
  events: Observable<object>;
}

interface MockActivatedRouteForEventDetails {
  snapshot: {
    paramMap: {
      get: (key: string) => string | null;
    };
    queryParamMap: ParamMap;
  };
  queryParamMap: Observable<ParamMap>;
  queryParams: Observable<object>;
}

interface MockDialogServiceForEventDetails {
  create: Mock;
}

interface MockCommunitiesServiceForEventDetails {
  get: Mock<(id: Id<'organizers'>) => Promise<Community | null>>;
}

interface ContactDialogConfigForEventDetails {
  zContent: typeof ContactCommunityDialogComponent;
  zData: ContactCommunityDialogData;
  zDescription?: string;
  zHideFooter?: boolean;
  zTitle: string;
}

describe('EventDetailsComponent', () => {
  let component: EventDetailsComponent;
  let fixture: ComponentFixture<EventDetailsComponent>;

  // Properly typed mocks
  let mockAuthService: MockAuthServiceForEventDetails;
  let mockConvexClient: MockConvexClient;
  let mockPaymentService: MockPaymentServiceForEventDetails;
  let mockAppsService: MockApplicationsServiceForEventDetails;
  let mockRouter: MockRouterForEventDetails;
  let mockActivatedRoute: MockActivatedRouteForEventDetails;
  let mockDialogService: MockDialogServiceForEventDetails;
  let mockCommunitiesService: MockCommunitiesServiceForEventDetails;
  let mockResaleService: MockResaleServiceForEventDetails;
  let mockDarkMode: Pick<BraDarkMode, 'themeMode'>;
  let queryParamMapSubject: BehaviorSubject<ParamMap>;
  let eventDocsById: Map<string, EventDetail>;
  let availabilityByEventId: Map<string, AvailabilityForEventDetails>;

  const eventCreationTime = Date.parse('2023-01-01T00:00:00.000Z');

  const mockEvent = {
    _id: '1',
    _creationTime: eventCreationTime,
    title: 'Test Event',
    date: '2025-01-01T12:00:00Z',
    totalTickets: 100,
    // The seeded classic tier set: a $10 regular price, a supporter tier from
    // $40 with no ceiling, and a $5-$10 community tier.
    ticketTiers: [
      {
        id: 'regular',
        name: 'Regular',
        pricing: {kind: 'fixed', priceCents: 1000},
      },
      {
        id: 'supporter',
        name: 'Supporter',
        pricing: {kind: 'range', minCents: 4000},
      },
      {
        id: 'notaflof',
        name: 'Community',
        pricing: {kind: 'range', minCents: 500, maxCents: 1000},
      },
    ],
    status: 'published',
    organizerId: 'org1',
  } as unknown as EventDetail;

  const userSubject = new BehaviorSubject<{_id: string; name: string} | null>({
    _id: 'u1',
    name: 'Test User',
  });

  const defaultAvailability: AvailabilityForEventDetails = {
    totalTickets: 100,
    soldCount: 0,
    remainingTickets: 100,
    ticketSalesStatus: 'active',
    isSoldOut: false,
    userTicketCount: 0,
    resaleAvailable: 0,
    resaleEnabled: false,
    purchaseAccess: {allowed: true, source: 'direct'},
  };

  beforeEach(async () => {
    userSubject.next({
      _id: 'u1',
      name: 'Test User',
    });

    mockAuthService = {
      user: () => userSubject.value,
      userRole: () => 'user',
      isAuthenticated: () => true,
      email: () => 'test@example.com',
      getFileUrl: () => 'http://test.com/img.jpg',
      logout: vi.fn(),
    };

    eventDocsById = new Map([['1', {...mockEvent}]]);
    availabilityByEventId = new Map([['1', {...defaultAvailability}]]);

    mockConvexClient = createMockConvexClient();
    const onUpdate = vi
      .fn()
      .mockImplementation((queryRef, args, onData: (data: unknown) => void) => {
        void queryRef;
        const typedArgs = args as Record<string, string>;

        if ('id' in typedArgs) {
          const eventId = typedArgs.id;
          emitAsync(
            onData,
            eventDocsById.get(eventId) ?? eventDocsById.get('1') ?? null,
          );
          return () => void 0;
        }

        if ('eventId' in typedArgs) {
          const eventId = typedArgs.eventId;
          emitAsync(onData, availabilityByEventId.get(eventId) ?? null);
          return () => void 0;
        }

        // Trust query (checkUserTrust) has organizerId only (userId derived server-side)
        if (
          'organizerId' in typedArgs &&
          !('eventId' in typedArgs) &&
          !('id' in typedArgs)
        ) {
          emitAsync(onData, {trusted: true, source: 'direct', via: null});
          return () => void 0;
        }

        emitAsync(onData, null);
        return () => void 0;
      });

    mockConvexClient.onUpdate = onUpdate;
    mockConvexClient.client.onUpdate = onUpdate;

    mockPaymentService = {
      startPrimaryCheckoutSession: vi.fn().mockResolvedValue({
        orderId: 'order_123',
        stripeCheckoutSessionId: 'cs_123',
        clientSecret: 'secret_123',
        connectedAccountId: null,
      }),
      startGuestCheckoutSession: vi.fn().mockResolvedValue({
        orderId: 'order_guest_123',
        stripeCheckoutSessionId: 'cs_guest_123',
        clientSecret: 'secret_guest_123',
        connectedAccountId: null,
      }),
      startResaleCheckoutSession: vi.fn().mockResolvedValue({
        orderId: 'order_resale_123',
        stripeCheckoutSessionId: 'cs_resale_123',
        clientSecret: 'secret_resale_123',
        connectedAccountId: null,
      }),
      syncCheckoutSession: vi.fn().mockResolvedValue({state: 'completed'}),
      getCheckoutStatus: vi.fn().mockResolvedValue({state: 'completed'}),
      initiateGuestSession: vi
        .fn()
        .mockResolvedValue({sessionToken: 'guest_session_123'}),
      rememberGuestSessionToken: vi.fn(),
      triggerRefresh: vi.fn(),
      claimFreeTicket: vi.fn().mockResolvedValue({success: true}),
    };

    mockAppsService = {
      getMyApplication: vi.fn().mockResolvedValue({status: 'approved'}),
      getMyApplicationForOrganizer: vi
        .fn()
        .mockResolvedValue({status: 'approved'}),
    };

    queryParamMapSubject = new BehaviorSubject(convertToParamMap({}));
    mockRouter = {
      url: '/events/1?buy=true&source=sidebar#details',
      navigate: vi.fn(),
      createUrlTree: vi.fn().mockReturnValue({}),
      // The guest checkout's sign-in link builds its return URL from this.
      parseUrl: vi.fn().mockReturnValue({queryParams: {}}),
      serializeUrl: vi.fn().mockReturnValue('mock-url'),
      events: of({}),
    };

    mockActivatedRoute = {
      snapshot: {
        paramMap: {
          get: (_key: string) => '1',
        },
        queryParamMap: convertToParamMap({}),
      },
      queryParamMap: queryParamMapSubject.asObservable(),
      queryParams: of({}),
    };
    mockResaleService = {
      subscribeToResaleNotifications: vi.fn().mockResolvedValue('sub_123'),
      listTicketForResale: vi.fn().mockResolvedValue('listing_123'),
      cancelResaleListing: vi.fn().mockResolvedValue(undefined),
      getMyResaleListings: vi.fn().mockResolvedValue([]),
    };

    mockDialogService = {
      create: vi.fn(),
    };
    mockCommunitiesService = {
      get: vi.fn().mockResolvedValue({
        _id: 'org1',
        name: 'Void Collective',
        slug: 'void-collective',
        logoUrl: '/braket.svg',
        email: 'hello@voidcollective.test',
        contactInfo: 'Signal-only contact hours: Tuesdays and Thursdays.',
      }),
    };
    mockDarkMode = {
      themeMode: signal(EDarkModes.LIGHT),
    };
    await TestBed.configureTestingModule({
      imports: [EventDetailsComponent],
      providers: [
        {provide: AuthService, useValue: mockAuthService},
        {provide: CONVEX, useValue: mockConvexClient},
        {provide: PaymentService, useValue: mockPaymentService},
        {provide: ApplicationsService, useValue: mockAppsService},
        {provide: Router, useValue: mockRouter},
        {provide: ActivatedRoute, useValue: mockActivatedRoute},
        {provide: CommunitiesService, useValue: mockCommunitiesService},
        {
          provide: STRIPE_CONFIG,
          useValue: {publishableKey: 'pk_test_fake', mockPayments: true},
        },
        {provide: ResaleService, useValue: mockResaleService},
        {provide: BraDialogService, useValue: mockDialogService},
        {provide: BraDarkMode, useValue: mockDarkMode},
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EventDetailsComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '1');
  });

  it('sets initialized after the first render pass', async () => {
    await fixture.whenStable();

    expect(component.initialized()).toBe(true);
  });

  it('does not set initialized when destroyed before the first render pass', async () => {
    const preRenderFixture = TestBed.createComponent(EventDetailsComponent);
    const preRenderComponent = preRenderFixture.componentInstance;
    const initializedSetSpy = vi.spyOn(preRenderComponent.initialized, 'set');

    preRenderFixture.componentRef.setInput('id', '1');
    preRenderFixture.destroy();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(initializedSetSpy).not.toHaveBeenCalled();
    expect(preRenderComponent.initialized()).toBe(false);
  });

  it('should load event data on init', async () => {
    await fixture.whenStable();
    const eventCall = mockConvexClient.client.onUpdate.mock.calls.find(
      (_call) => 'id' in (_call[1] as Record<string, string>),
    );
    expect(eventCall?.[1]).toEqual({id: '1'});
    expect(component.event()).toEqual(mockEvent);
    expect(component.loading()).toBe(false);
  });

  it('should reload event data when id input changes', async () => {
    await fixture.whenStable();
    eventDocsById.set('2', {...mockEvent, _id: '2' as Id<'events'>});
    fixture.componentRef.setInput('id', '2');
    await fixture.whenStable();
    const hasId2Call = mockConvexClient.client.onUpdate.mock.calls.some(
      (_call) => (_call[1] as Record<string, string>).id === '2',
    );
    expect(hasId2Call).toBe(true);
  });

  it('shows a clear not-found state for an invalid event route', async () => {
    eventDocsById.clear();
    availabilityByEventId.clear();
    fixture.componentRef.setInput('id', 'missing');
    await fixture.whenStable();

    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventDetailsHarness,
    );

    expect(component.event()).toBeNull();
    expect(component.eventNotFound()).toBe(true);
    expect(await harness.isNotFoundVisible()).toBe(true);
    expect(await harness.getNotFoundText()).toContain('Event Not Found');
    expect(await harness.getNotFoundText()).toContain('Back to home');
  });

  it('should open payment sidebar when buy input is true', async () => {
    await fixture.whenStable(); // Wait for event to load
    fixture.componentRef.setInput('buy', 'true');
    // Effect runs
    await fixture.whenStable();
    expect(component.isPaymentSidebarOpen()).toBe(true);
  });

  it('navigates to login with the current internal event URL', () => {
    mockRouter.url = '/events/1?buy=true&source=sidebar#details';

    component.navigateToLogin();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: {returnUrl: '/events/1?buy=true&source=sidebar#details'},
    });
  });

  it('does not reset active checkout state when buy input is already open', async () => {
    await fixture.whenStable();
    component.isPaymentSidebarOpen.set(true);
    component.paymentStatus.set('processing');
    component.selectTier('supporter');
    component.ticketQuantity.set(2);

    fixture.componentRef.setInput('buy', 'true');
    await fixture.whenStable();

    expect(component.isPaymentSidebarOpen()).toBe(true);
    expect(component.paymentStatus()).toBe('processing');
    expect(component.selectedTier()?.id).toBe('supporter');
    expect(component.ticketQuantity()).toBe(2);
  });

  it('closes the sidebar and resets checkout state when buy param is removed (browser back)', async () => {
    await fixture.whenStable();

    // Simulate sidebar being open with active Stripe session (mid-checkout)
    fixture.componentRef.setInput('buy', 'true');
    await fixture.whenStable();
    expect(component.isPaymentSidebarOpen()).toBe(true);

    component.paymentStatus.set('processing');
    component.activeOrderId.set('order_123');
    component.activeCheckoutSessionId.set('cs_123');
    component.guestEmail.set('guest@test.com');

    // Clear navigate call history so we can assert no new navigation fires on back
    mockRouter.navigate.mockClear();

    // Simulate browser back: URL loses ?buy=true, input becomes undefined
    fixture.componentRef.setInput('buy', undefined);
    await fixture.whenStable();

    expect(component.isPaymentSidebarOpen()).toBe(false);
    expect(component.paymentStatus()).toBe('idle');
    expect(component.activeOrderId()).toBeNull();
    expect(component.activeCheckoutSessionId()).toBeNull();
    expect(component.guestEmail()).toBeNull();
    // No URL navigation — the browser already updated the URL
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it('should load application status on init', async () => {
    await fixture.whenStable();
    expect(mockAppsService.getMyApplicationForOrganizer).toHaveBeenCalledWith(
      'org1',
    );
    expect(component.applicationStatus()).toBe('approved');
  });

  it('reacts to same-component query param updates', async () => {
    await fixture.whenStable();

    queryParamMapSubject.next(
      convertToParamMap({
        token: 'magic-123',
        resumeGuestEmail: 'guest@example.com',
        resumeGuestSessionToken: 'session-123',
      }),
    );
    await fixture.whenStable();

    expect(component.magicLinkToken()).toBe('magic-123');
    expect(component.resumeGuestEmail()).toBe('guest@example.com');
    expect(component.resumeGuestSessionToken()).toBe('session-123');
    expect(mockPaymentService.rememberGuestSessionToken).toHaveBeenCalledWith(
      'guest@example.com',
      'session-123',
    );
  });

  it('restores focus to the trigger element when closePaymentSidebar is called', async () => {
    await fixture.whenStable();
    const trigger = document.createElement('button');
    trigger.type = 'button';
    document.body.appendChild(trigger);
    trigger.focus();

    component.openPaymentSidebar(false);
    expect(component.isPaymentSidebarOpen()).toBe(true);

    component.closePaymentSidebar();

    expect(document.activeElement).toBe(trigger);

    document.body.removeChild(trigger);
  });

  it('moves focus into the checkout sidebar when opened from the event page', async () => {
    await fixture.whenStable();

    const eventDetailsHarness =
      await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );
    const checkoutHarness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      CheckoutSidebarHarness,
    );
    const host = fixture.nativeElement as HTMLElement;
    const trigger = host.querySelector<HTMLButtonElement>(
      '[data-testid="get-tickets-button"]',
    );

    expect(trigger).not.toBeNull();

    trigger!.focus();
    expect(document.activeElement).toBe(trigger);

    await eventDetailsHarness.clickGetTickets();
    await fixture.whenStable();
    await checkoutHarness.waitForCloseButtonFocus();

    expect(await checkoutHarness.isCloseButtonFocused()).toBe(true);
    expect(document.activeElement).not.toBe(trigger);
  });

  it('should use regular tier price by default', async () => {
    // Already set up with mockEvent from getOne
    await fixture.whenStable();
    component.ticketQuantity.set(2);
    expect(component.totalAmount()).toBe(2000);
  });

  it('should calculate total for supporter tier', async () => {
    await fixture.whenStable();
    component.ticketQuantity.set(1);
    component.selectTier('supporter');

    // Starts at the supporter minimum
    expect(component.totalAmount()).toBe(4000);

    // Custom supporter amount
    component.onCustomAmountInput('50');
    expect(component.totalAmount()).toBe(5000);
  });

  it('should calculate total for NOTAFLOF tier', async () => {
    await fixture.whenStable();
    component.ticketQuantity.set(1);
    component.selectTier('notaflof');

    expect(component.totalAmount()).toBe(500); // min

    component.onCustomAmountInput('0');
    expect(component.totalAmount()).toBe(0);
    // A $0 amount below the $5 minimum is never a free ticket.
    expect(component.amountError()).toBe('Minimum amount is $5.00');
  });

  it('opens the contact dialog from the event details page', async () => {
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventDetailsHarness,
    );

    expect(await harness.isContactCommunityButtonVisible()).toBe(true);

    await harness.clickContactCommunityButton();

    const config = mockDialogService.create.mock.calls.at(-1)?.[0] as
      ContactDialogConfigForEventDetails | undefined;

    expect(config).toMatchObject({
      zTitle: 'Contact Void Collective',
      zContent: ContactCommunityDialogComponent,
      zHideFooter: true,
    });
    expect(config?.zData).toMatchObject({
      organizerName: 'Void Collective',
      organizerEmail: 'hello@voidcollective.test',
      organizerContactInfo:
        'Signal-only contact hours: Tuesdays and Thursdays.',
    });
  });

  it('shows freeform contact details in the contact dialog data when email is missing', async () => {
    const mockOrg = {name: 'Org Name', contactInfo: 'Call me at 555-1234'};
    mockCommunitiesService.get.mockResolvedValue(mockOrg as Community);

    // Update mockEvent to have organizerId so it gets fetched
    const eventWithOrg = {...mockEvent, organizerId: 'org-1' as never};
    eventDocsById.set('org-test', eventWithOrg);

    // Trigger resource reload by changing ID
    fixture.componentRef.setInput('id', 'org-test');
    await fixture.whenStable();

    component.contactOrganizer();

    const config = mockDialogService.create.mock.calls.at(-1)?.[0] as
      ContactDialogConfigForEventDetails | undefined;

    expect(config).toMatchObject({
      zTitle: 'Contact Org Name',
      zContent: ContactCommunityDialogComponent,
    });
    expect(config?.zData).toMatchObject({
      organizerName: mockOrg.name,
      organizerContactInfo: mockOrg.contactInfo,
    });
  });

  it('shows the fallback contact dialog state when no contact info is provided', async () => {
    const mockOrg = {name: 'Org Name'};
    mockCommunitiesService.get.mockResolvedValue(mockOrg as Community);

    // Update mockEvent to have organizerId
    const eventWithOrg = {...mockEvent, organizerId: 'org-2' as never};
    eventDocsById.set('org-test-2', eventWithOrg);

    fixture.componentRef.setInput('id', 'org-test-2');
    await fixture.whenStable();

    component.contactOrganizer();

    const config = mockDialogService.create.mock.calls.at(-1)?.[0] as
      ContactDialogConfigForEventDetails | undefined;

    expect(config).toMatchObject({
      zTitle: 'Contact Org Name',
      zContent: ContactCommunityDialogComponent,
      zDescription: expect.stringMatching(/not shared/i) as string,
    });
    expect(config?.zData).toMatchObject({
      organizerName: mockOrg.name,
      organizerEmail: undefined,
      organizerContactInfo: undefined,
    });
  });

  describe('resale state', () => {
    it('should derive resaleAvailable and resaleEnabled from availability', async () => {
      // Default mock has resaleAvailable: 0, resaleEnabled: false
      await fixture.whenStable();
      expect(component.resaleAvailable()).toBe(0);
      expect(component.resaleEnabled()).toBe(false);
      expect(component.isResalePurchase()).toBe(false);
    });

    it('should detect resale purchase when sold out with resale available', async () => {
      // Reconfigure availability for sold-out + resale scenario
      availabilityByEventId.set('resale-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 2,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      // Trigger resource reload
      fixture.componentRef.setInput('id', 'resale-test');
      await fixture.whenStable();

      expect(component.isSoldOut()).toBe(true);
      expect(component.resaleEnabled()).toBe(true);
      expect(component.resaleAvailable()).toBe(2);
      expect(component.isResalePurchase()).toBe(true);
    });

    it('preselects a tier that has a listed resale ticket', async () => {
      availabilityByEventId.set('resale-tier-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 1,
        resaleTierIds: ['supporter'],
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'resale-tier-test');
      await fixture.whenStable();

      expect(component.isResalePurchase()).toBe(true);
      expect(component.selectedTier()?.id).toBe('supporter');
      expect([...component.soldOutTierIdSet()]).toEqual([
        'regular',
        'notaflof',
      ]);
    });

    it('should force resale checkout totals to a single ticket even when quantity was higher', async () => {
      availabilityByEventId.set('resale-single-quantity-total-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 2,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'resale-single-quantity-total-test');
      await fixture.whenStable();

      component.ticketQuantity.set(3);

      expect(component.isResalePurchase()).toBe(true);
      expect(component.checkoutQuantity()).toBe(1);
      expect(component.totalAmount()).toBe(1000);
    });

    it('should allow buying when sold out but resale is available', async () => {
      availabilityByEventId.set('resale-buy-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 1,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'resale-buy-test');
      await fixture.whenStable();

      expect(component.canBuyTickets()).toBe(true);
    });

    it('should not allow buying when sold out and resale is not enabled', async () => {
      availabilityByEventId.set('no-resale-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 0,
        resaleEnabled: false,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'no-resale-test');
      await fixture.whenStable();

      expect(component.canBuyTickets()).toBe(false);
    });

    it('should not allow buying when sold out and resale enabled but none available', async () => {
      availabilityByEventId.set('empty-resale-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 0,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'empty-resale-test');
      await fixture.whenStable();

      expect(component.canBuyTickets()).toBe(false);
    });

    it('spaces the sold-out status from the resale notification action', async () => {
      availabilityByEventId.set('sold-out-notify-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 0,
        resaleEnabled: true,
        isSubscribedToResaleNotifications: false,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'sold-out-notify-test');
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );

      expect(await harness.isSoldOutBannerVisible()).toBe(true);
      expect(await harness.isResaleNotifyButtonVisible()).toBe(true);
      expect(
        await harness.getSoldOutStatusActionGapPx(),
      ).toBeGreaterThanOrEqual(12);
    });

    it('should hide resale available banner when sales are paused even if resale tickets exist', async () => {
      availabilityByEventId.set('paused-resale-banner-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'paused',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 2,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'paused-resale-banner-test');
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );

      // Purchases are blocked when sales are paused — banner must not mislead
      expect(component.canBuyTickets()).toBe(false);
      expect(await harness.isResaleAvailableBannerVisible()).toBe(false);
      expect(await harness.isSoldOutBannerVisible()).toBe(true);
    });

    it('should hide resale available banner when sales are ended even if resale tickets exist', async () => {
      availabilityByEventId.set('ended-resale-banner-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'ended',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 1,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'ended-resale-banner-test');
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );

      expect(component.canBuyTickets()).toBe(false);
      expect(await harness.isResaleAvailableBannerVisible()).toBe(false);
      expect(await harness.isSoldOutBannerVisible()).toBe(true);
    });
  });

  describe('role-based purchase eligibility on private events', () => {
    // Private event (no visibility field defaults to private)
    const privateEventId = 'private-role-test';

    beforeEach(() => {
      eventDocsById.set(privateEventId, {
        ...mockEvent,
        _id: privateEventId,
      } as unknown as EventDetail);
      availabilityByEventId.set(privateEventId, {...defaultAvailability});
    });

    /** Helper: override trust to return not-trusted so only role grants access */
    function mockUntrusted() {
      mockConvexClient.client.onUpdate.mockImplementation(
        (queryRef, args, onData: (data: unknown) => void) => {
          void queryRef;
          const typedArgs = args as Record<string, string>;
          if ('id' in typedArgs) {
            emitAsync(onData, eventDocsById.get(typedArgs.id) ?? null);
            return () => void 0;
          }
          if ('eventId' in typedArgs) {
            emitAsync(
              onData,
              availabilityByEventId.get(typedArgs.eventId) ?? null,
            );
            return () => void 0;
          }
          if (
            'organizerId' in typedArgs &&
            !('eventId' in typedArgs) &&
            !('id' in typedArgs)
          ) {
            emitAsync(onData, {trusted: false, source: 'direct', via: null});
            return () => void 0;
          }
          emitAsync(onData, null);
          return () => void 0;
        },
      );
    }

    it('should not allow regular user to buy on private event without trust', async () => {
      mockAuthService.userRole = () => 'user';
      availabilityByEventId.set(privateEventId, {
        ...defaultAvailability,
        purchaseAccess: {allowed: false},
      });
      mockUntrusted();

      fixture.componentRef.setInput('id', privateEventId);
      await fixture.whenStable();

      expect(component.canBuyTickets()).toBe(false);
    });

    it('opens checkout once purchase access resolves after buy=true is already present', async () => {
      let emitTrustUpdate: ((data: unknown) => void) | null = null;
      let emitAvailabilityUpdate: ((data: unknown) => void) | null = null;
      availabilityByEventId.set(privateEventId, {
        ...defaultAvailability,
        purchaseAccess: {allowed: false},
      });
      const trustAwareOnUpdate = vi
        .fn()
        .mockImplementation(
          (queryRef, args, onData: (data: unknown) => void) => {
            void queryRef;
            const typedArgs = args as Record<string, string>;

            if ('id' in typedArgs) {
              emitAsync(onData, eventDocsById.get(typedArgs.id) ?? null);
              return () => void 0;
            }

            if ('eventId' in typedArgs) {
              // Capture the raw callback for later manual (post-subscription)
              // emissions; defer only the initial emission.
              emitAvailabilityUpdate = onData;
              emitAsync(
                onData,
                availabilityByEventId.get(typedArgs.eventId) ?? null,
              );
              return () => void 0;
            }

            if (
              'organizerId' in typedArgs &&
              !('eventId' in typedArgs) &&
              !('id' in typedArgs)
            ) {
              emitTrustUpdate = onData;
              emitAsync(onData, {trusted: false, source: 'direct', via: null});
              return () => void 0;
            }

            emitAsync(onData, null);
            return () => void 0;
          },
        );

      mockConvexClient.onUpdate = trustAwareOnUpdate;
      mockConvexClient.client.onUpdate = trustAwareOnUpdate;

      fixture.componentRef.setInput('id', privateEventId);
      fixture.componentRef.setInput('buy', 'true');
      await fixture.whenStable();

      expect(component.isPaymentSidebarOpen()).toBe(false);
      expect(emitTrustUpdate).not.toBeNull();
      expect(emitAvailabilityUpdate).not.toBeNull();

      emitTrustUpdate!({trusted: true, source: 'direct', via: null});
      emitAvailabilityUpdate!({
        ...defaultAvailability,
        purchaseAccess: {allowed: true, source: 'direct'},
      });
      await fixture.whenStable();

      expect(component.canBuyTickets()).toBe(true);
      expect(component.isPaymentSidebarOpen()).toBe(true);
    });
  });

  describe('resale notifications', () => {
    it('should reflect subscription state from availability on load', async () => {
      availabilityByEventId.set('subscribed-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 0,
        resaleEnabled: true,
        isSubscribedToResaleNotifications: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'subscribed-test');
      await fixture.whenStable();

      expect(component.isSubscribedToResale()).toBe(true);
    });

    it('should subscribe to resale notifications', async () => {
      await fixture.whenStable();

      await component.subscribeToResaleNotifications();

      expect(
        mockResaleService.subscribeToResaleNotifications,
      ).toHaveBeenCalledWith('1');
      expect(component.isSubscribedToResale()).toBe(true);
    });

    it('should handle subscription errors gracefully', async () => {
      const toastErrorSpy = vi.spyOn(toast, 'error');
      mockResaleService.subscribeToResaleNotifications.mockRejectedValue(
        new Error('Already subscribed'),
      );
      await fixture.whenStable();

      await component.subscribeToResaleNotifications();

      expect(component.isSubscribedToResale()).toBe(false);
      expect(component.isSubscribing()).toBe(false);
      expect(toastErrorSpy).toHaveBeenCalledWith('Already subscribed');
    });

    it('should ignore duplicate subscribe clicks while request is in flight', async () => {
      let resolve: (value: string) => void;
      mockResaleService.subscribeToResaleNotifications.mockReturnValue(
        new Promise<string>((r) => {
          resolve = r;
        }),
      );
      await fixture.whenStable();

      const first = component.subscribeToResaleNotifications();
      const second = component.subscribeToResaleNotifications();

      expect(
        mockResaleService.subscribeToResaleNotifications,
      ).toHaveBeenCalledTimes(1);
      expect(component.isSubscribing()).toBe(true);

      resolve!('sub_789');
      await first;
      await second;

      expect(component.isSubscribing()).toBe(false);
      expect(component.isSubscribedToResale()).toBe(true);
    });
  });

  describe('resale sidebar behavior', () => {
    it('should allow opening sidebar when sold out with resale available', async () => {
      availabilityByEventId.set('sidebar-resale-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 3,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'sidebar-resale-test');
      await fixture.whenStable();
      component.ticketQuantity.set(3);

      component.openPaymentSidebar(false);
      expect(component.isPaymentSidebarOpen()).toBe(true);
      expect(component.ticketQuantity()).toBe(1);
    });

    it('should block opening sidebar when sold out without resale', async () => {
      availabilityByEventId.set('sidebar-no-resale-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 0,
        resaleEnabled: false,
        purchaseAccess: {allowed: true, source: 'direct'},
      });

      fixture.componentRef.setInput('id', 'sidebar-no-resale-test');
      await fixture.whenStable();

      component.openPaymentSidebar(false);
      expect(component.isPaymentSidebarOpen()).toBe(false);
    });

    it('routes embedded checkout through startResaleCheckoutSession for resale purchases', async () => {
      availabilityByEventId.set('resale-stripe-checkout-test', {
        totalTickets: 100,
        soldCount: 100,
        remainingTickets: 0,
        ticketSalesStatus: 'active',
        isSoldOut: true,
        userTicketCount: 0,
        resaleAvailable: 1,
        resaleEnabled: true,
        purchaseAccess: {allowed: true, source: 'direct'},
      });
      eventDocsById.set('resale-stripe-checkout-test', {
        ...mockEvent,
        _id: 'resale-stripe-checkout-test',
      } as unknown as EventDetail);

      fixture.componentRef.setInput('id', 'resale-stripe-checkout-test');
      await fixture.whenStable();

      mockPaymentService.startResaleCheckoutSession.mockClear();
      mockPaymentService.startPrimaryCheckoutSession.mockClear();

      await component.createCheckoutSession();
      await fixture.whenStable();

      expect(
        mockPaymentService.startResaleCheckoutSession,
      ).toHaveBeenCalledWith(
        'resale-stripe-checkout-test',
        'regular',
        1000,
        'light',
        undefined,
      );
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).not.toHaveBeenCalled();
    });

    it('passes the displayed NOTAFLOF total into primary checkout for multiple tickets', async () => {
      eventDocsById.set('notaflof-total-checkout-test', {
        ...mockEvent,
        _id: 'notaflof-total-checkout-test',
        ticketTiers: [
          {
            id: 'regular',
            name: 'Regular',
            pricing: {kind: 'fixed', priceCents: 1000},
          },
          {
            id: 'notaflof',
            name: 'Community',
            pricing: {kind: 'range', minCents: 1500, maxCents: 3000},
          },
        ],
      } as unknown as EventDetail);
      fixture.componentRef.setInput('id', 'notaflof-total-checkout-test');
      await fixture.whenStable();

      component.ticketQuantity.set(2);
      component.selectTier('notaflof');

      expect(component.totalAmount()).toBe(3000);

      await component.createCheckoutSession();

      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).toHaveBeenCalledWith(
        'notaflof-total-checkout-test',
        2,
        'notaflof',
        3000,
        'light',
        undefined,
      );
    });
  });

  describe('organizer-defined tiers', () => {
    const tierEventId = 'tier-sold-out-test';
    let emitAvailabilityUpdate: ((data: unknown) => void) | null;
    let emitEventUpdates: ((data: unknown) => void)[];

    /** Loads a tier event and keeps the availability callback for live pushes. */
    async function loadTierEvent(
      availability: Partial<AvailabilityForEventDetails> = {},
      ticketTiers: EventDetail['ticketTiers'] = mockEvent.ticketTiers,
    ): Promise<void> {
      emitAvailabilityUpdate = null;
      emitEventUpdates = [];
      eventDocsById.set(tierEventId, {
        ...mockEvent,
        _id: tierEventId,
        ticketTiers,
      } as unknown as EventDetail);
      const initialAvailability = {...defaultAvailability, ...availability};
      const liveOnUpdate = vi
        .fn()
        .mockImplementation(
          (queryRef, args, onData: (data: unknown) => void) => {
            void queryRef;
            const typedArgs = args as Record<string, string>;
            if ('id' in typedArgs) {
              if (typedArgs.id === tierEventId) emitEventUpdates.push(onData);
              emitAsync(onData, eventDocsById.get(typedArgs.id) ?? null);
            } else if ('eventId' in typedArgs) {
              emitAvailabilityUpdate = onData;
              emitAsync(onData, initialAvailability);
            } else if ('organizerId' in typedArgs) {
              emitAsync(onData, {trusted: true, source: 'direct', via: null});
            } else {
              emitAsync(onData, null);
            }
            return () => void 0;
          },
        );
      mockConvexClient.onUpdate = liveOnUpdate;
      mockConvexClient.client.onUpdate = liveOnUpdate;

      fixture.componentRef.setInput('id', tierEventId);
      await fixture.whenStable();
    }

    async function pushAvailability(
      availability: Partial<AvailabilityForEventDetails>,
    ): Promise<void> {
      expect(emitAvailabilityUpdate).not.toBeNull();
      emitAvailabilityUpdate!({...defaultAvailability, ...availability});
      await fixture.whenStable();
    }

    /** Pushes a live update of the event document, as Convex would. */
    async function pushEvent(overrides: Partial<EventDetail>): Promise<void> {
      expect(emitEventUpdates.length).toBeGreaterThan(0);
      const doc = {...mockEvent, _id: tierEventId, ...overrides};
      for (const emit of emitEventUpdates) emit(doc);
      await fixture.whenStable();
    }

    async function pushTiers(
      ticketTiers: EventDetail['ticketTiers'],
    ): Promise<void> {
      await pushEvent({ticketTiers});
    }

    function stopTier(tierId: string): EventDetail['ticketTiers'] {
      return mockEvent.ticketTiers.map((tier) =>
        tier.id === tierId ? {...tier, salesStopped: true} : tier,
      );
    }

    it('starts on the first tier still on sale and shows a stopped tier as sales ended', async () => {
      await loadTierEvent({}, stopTier('regular'));
      component.openPaymentSidebar(false);
      await fixture.whenStable();

      expect(component.selectedTier()?.id).toBe('supporter');

      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      expect(await checkout.getTierNames()).toEqual([
        'Regular',
        'Supporter',
        'Community',
      ]);
      expect(await checkout.isTierSalesStopped('regular')).toBe(true);
      expect(await checkout.isTierDisabled('regular')).toBe(true);
      expect(await checkout.isTierSelected('supporter')).toBe(true);
    });

    it('moves the buyer off a tier the organizer stops while they are choosing', async () => {
      await loadTierEvent();
      component.openPaymentSidebar(false);
      component.selectTier('notaflof');
      component.onCustomAmountInput('8');

      await pushTiers(stopTier('notaflof'));

      expect(component.selectedTier()?.id).toBe('regular');
      expect(component.totalAmount()).toBe(1000);
      await component.createCheckoutSession();
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).toHaveBeenLastCalledWith(
        tierEventId,
        1,
        'regular',
        1000,
        'light',
        undefined,
      );
    });

    it('shows TIER_NOT_ON_SALE and lets the buyer retry with another tier', async () => {
      await loadTierEvent();
      component.openPaymentSidebar(false);
      component.selectTier('notaflof');

      // PaymentService maps the TIER_NOT_ON_SALE code to its buyer-facing copy.
      const notOnSaleMessage =
        'That tier is no longer on sale. Choose another tier.';
      mockPaymentService.startPrimaryCheckoutSession.mockRejectedValueOnce(
        new Error(notOnSaleMessage),
      );
      await expect(component.createCheckoutSession()).rejects.toThrow(
        notOnSaleMessage,
      );
      component.onStripePaymentError(notOnSaleMessage);
      await pushTiers(stopTier('notaflof'));

      expect(component.paymentStatus()).toBe('error');
      expect(component.paymentErrorMessage()).toBe(notOnSaleMessage);
      expect(component.canBuyTickets()).toBe(true);

      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      await checkout.clickRetry();
      await fixture.whenStable();

      expect(component.paymentStatus()).toBe('idle');
      expect(component.selectedTier()?.id).toBe('regular');
      expect(await checkout.isTierSalesStopped('notaflof')).toBe(true);

      await checkout.selectTier('notaflof');
      await fixture.whenStable();
      expect(component.selectedTier()?.id).toBe('regular');

      await component.createCheckoutSession();
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).toHaveBeenLastCalledWith(
        tierEventId,
        1,
        'regular',
        1000,
        'light',
        undefined,
      );
    });

    it('shows a disabled checkout with the reason when every tier is stopped or sold out', async () => {
      await loadTierEvent(
        {soldOutTierIds: ['regular']},
        mockEvent.ticketTiers.map((tier) =>
          tier.id === 'regular' ? tier : {...tier, salesStopped: true},
        ),
      );
      component.openPaymentSidebar(false);
      await fixture.whenStable();

      expect(component.selectedTier()).toBeNull();
      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      expect(await checkout.isStripePaymentVisible()).toBe(false);
      expect(await checkout.isFreeTicketVisible()).toBe(false);
      expect(await checkout.isAmountInvalidCtaDisabled()).toBe(true);
      expect(await checkout.getAmountInvalidMessage()).toMatch(/no tiers/i);
      await expect(component.createCheckoutSession()).rejects.toThrow(
        /no tiers/i,
      );
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).not.toHaveBeenCalled();
    });

    it('starts on the first tier that is not sold out and shows sold-out tiers as unavailable', async () => {
      await loadTierEvent({soldOutTierIds: ['regular']});
      component.openPaymentSidebar(false);
      await fixture.whenStable();

      expect(component.selectedTier()?.id).toBe('supporter');

      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      expect(await checkout.isTierSoldOut('regular')).toBe(true);
      expect(await checkout.isTierDisabled('regular')).toBe(true);
      expect(await checkout.isTierSelected('supporter')).toBe(true);
      expect(await checkout.getTotalText()).toBe('$40.00');
    });

    it('moves the buyer off a tier that sells out while they are choosing', async () => {
      await loadTierEvent();
      component.openPaymentSidebar(false);
      component.selectTier('notaflof');
      component.onCustomAmountInput('8');
      expect(component.totalAmount()).toBe(800);

      await pushAvailability({soldOutTierIds: ['notaflof']});

      expect(component.selectedTier()?.id).toBe('regular');
      expect(component.totalAmount()).toBe(1000);
      expect(component.amountError()).toBeNull();
    });

    it('clears a tier that becomes vetted only while the buyer is choosing', async () => {
      await loadTierEvent();
      component.openPaymentSidebar(false);
      component.selectTier('notaflof');

      await pushAvailability({lockedTierIds: ['notaflof']});

      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      expect(await checkout.isTierLocked('notaflof')).toBe(true);
      expect(component.selectedTier()).toBeNull();

      // Back on sale to this buyer: their pick returns, not another price.
      await pushAvailability({lockedTierIds: []});
      expect(await checkout.isTierSelected('notaflof')).toBe(true);
    });

    it('shows TIER_SOLD_OUT, keeps the event on sale, and lets the buyer retry with another tier', async () => {
      await loadTierEvent();
      component.openPaymentSidebar(false);
      component.selectTier('notaflof');

      // PaymentService maps the TIER_SOLD_OUT code to its buyer-facing copy.
      const tierSoldOutMessage =
        'There are not enough tickets left in that tier. Choose fewer tickets or another tier.';
      mockPaymentService.startPrimaryCheckoutSession.mockRejectedValueOnce(
        new Error(tierSoldOutMessage),
      );
      await expect(component.createCheckoutSession()).rejects.toThrow(
        tierSoldOutMessage,
      );
      // The embedded checkout reports the failure back to the page.
      component.onStripePaymentError(tierSoldOutMessage);
      await pushAvailability({soldOutTierIds: ['notaflof']});

      expect(component.paymentStatus()).toBe('error');
      expect(component.paymentErrorMessage()).toBe(tierSoldOutMessage);
      expect(component.isSoldOut()).toBe(false);
      expect(component.canBuyTickets()).toBe(true);
      const page = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );
      expect(await page.isSoldOutBannerVisible()).toBe(false);

      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      await checkout.clickRetry();
      await fixture.whenStable();

      expect(component.paymentStatus()).toBe('idle');
      expect(component.selectedTier()?.id).toBe('regular');
      expect(await checkout.isTierSoldOut('notaflof')).toBe(true);

      await checkout.selectTier('supporter');
      await fixture.whenStable();
      expect(component.selectedTier()?.id).toBe('supporter');

      await component.createCheckoutSession();
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).toHaveBeenLastCalledWith(
        tierEventId,
        1,
        'supporter',
        4000,
        'light',
        undefined,
      );
    });

    it('claims a free tier through the free-ticket path with its tier id', async () => {
      await loadTierEvent();
      eventDocsById.set('free-tier-test', {
        ...mockEvent,
        _id: 'free-tier-test',
        ticketTiers: [
          {
            id: 'tier_doors',
            name: 'Doors',
            pricing: {kind: 'fixed', priceCents: 0},
          },
        ],
      } as unknown as EventDetail);
      fixture.componentRef.setInput('id', 'free-tier-test');
      await fixture.whenStable();

      expect(component.totalAmount()).toBe(0);
      await component.onFreeTicketClaimed();

      expect(mockPaymentService.claimFreeTicket).toHaveBeenCalledWith(
        'free-tier-test',
        1,
        'tier_doors',
      );
      expect(component.paymentStatus()).toBe('success');
    });

    describe('after the buyer closes checkout', () => {
      async function openSidebar(): Promise<CheckoutSidebarHarness> {
        component.openPaymentSidebar(false);
        await fixture.whenStable();
        return TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          CheckoutSidebarHarness,
        );
      }

      it('shows what the server reports, with no client-side credit for their hold', async () => {
        await loadTierEvent({tierRemaining: {regular: 2}});
        const checkout = await openSidebar();
        await checkout.increaseQuantity();
        await component.createCheckoutSession();
        component.closePaymentSidebar();

        // The server already counts the buyer's own hold as theirs, so a
        // sold-out answer means sold out for them too.
        await pushAvailability({
          isSoldOut: true,
          soldOutTierIds: ['regular'],
          tierRemaining: {regular: 0},
        });

        expect(component.isSoldOut()).toBe(true);
        const page = await TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          EventDetailsHarness,
        );
        expect(await page.isSoldOutBannerVisible()).toBe(true);
      });

      it('does not send a guest session for a signed-in buyer', async () => {
        await loadTierEvent();
        const availabilityCalls = (
          mockConvexClient.onUpdate.mock.calls as unknown[][]
        )
          .map((call) => call[1] as Record<string, unknown>)
          .filter((args) => 'eventId' in args);

        expect(availabilityCalls.length).toBeGreaterThan(0);
        for (const args of availabilityCalls) {
          expect(args).not.toHaveProperty('guestSessionToken');
        }
      });

      describe('a free claim that finishes after checkout closed', () => {
        const doors = {
          id: 'tier_doors',
          name: 'Doors',
          pricing: {kind: 'fixed', priceCents: 0},
        } as const;

        /**
         * Starts a free claim, closes checkout, reopens it, and picks the
         * paid tier, leaving the first claim in flight.
         */
        async function claimThenReopenPaid(claim: Promise<{success: boolean}>) {
          await loadTierEvent({}, [doors, mockEvent.ticketTiers[0]]);
          mockPaymentService.claimFreeTicket.mockReturnValueOnce(claim);
          let checkout = await openSidebar();
          await checkout.claimFreeTicket();
          component.closePaymentSidebar();
          await fixture.whenStable();
          checkout = await openSidebar();
          await checkout.selectTier('regular');
          return checkout;
        }

        it('refreshes tickets but does not replace the new checkout with its success', async () => {
          const claim = createDeferred<{success: boolean}>();
          const checkout = await claimThenReopenPaid(claim.promise);

          claim.resolve({success: true});
          await fixture.whenStable();

          expect(mockPaymentService.triggerRefresh).toHaveBeenCalled();
          expect(component.paymentStatus()).toBe('idle');
          expect(await checkout.isTierSelected('regular')).toBe(true);
          expect(await checkout.isStripePayButtonVisible()).toBe(true);
          const text = await checkout.getHostText();
          expect(text).not.toContain('your tickets are ready');
        });

        it('does not show its failure in the new checkout', async () => {
          const claim = createDeferred<{success: boolean}>();
          const checkout = await claimThenReopenPaid(claim.promise);

          claim.reject(new Error('claim failed'));
          await fixture.whenStable();

          expect(component.paymentStatus()).toBe('idle');
          expect(component.paymentErrorMessage()).toBeNull();
          expect(await checkout.isRetryVisible()).toBe(false);
          expect(await checkout.isStripePayButtonVisible()).toBe(true);
        });
      });

      it('ignores a session that finishes being created after checkout closed', async () => {
        await loadTierEvent();
        let resolveSession!: (value: {
          orderId: string;
          stripeCheckoutSessionId: string;
          clientSecret: string;
          connectedAccountId: string | null;
        }) => void;
        mockPaymentService.startPrimaryCheckoutSession.mockReturnValueOnce(
          new Promise((resolve) => {
            resolveSession = resolve;
          }),
        );
        await openSidebar();
        const pending = component.createCheckoutSession();
        component.closePaymentSidebar();
        expect(component.checkoutLocked()).toBe(false);

        resolveSession({
          orderId: 'order_late',
          stripeCheckoutSessionId: 'cs_late',
          clientSecret: 'secret_late',
          connectedAccountId: null,
        });
        await pending;

        const checkout = await openSidebar();
        expect(component.checkoutLocked()).toBe(false);
        expect(component.activeCheckoutSessionId()).toBeNull();
        expect(await checkout.isTierDisabled('regular')).toBe(false);
      });
    });

    describe('minimum card payment', () => {
      const quarter = {
        id: 'tier_quarter',
        name: 'Quarter',
        pricing: {kind: 'fixed', priceCents: 25},
      } as const;

      async function openSidebar(): Promise<CheckoutSidebarHarness> {
        component.openPaymentSidebar(false);
        await fixture.whenStable();
        return TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          CheckoutSidebarHarness,
        );
      }

      it('asks for more tickets instead of opening a $0.25 order', async () => {
        await loadTierEvent({}, [quarter]);
        const checkout = await openSidebar();

        expect(await checkout.isStripePaymentVisible()).toBe(false);
        expect(await checkout.getAmountInvalidMessage()).toMatch(
          /\$0\.50.*at least 2 tickets/i,
        );
        await expect(component.createCheckoutSession()).rejects.toThrow(
          'Minimum card payment is $0.50',
        );
        expect(
          mockPaymentService.startPrimaryCheckoutSession,
        ).not.toHaveBeenCalled();
      });

      it('checks out two $0.25 tickets', async () => {
        await loadTierEvent({}, [quarter]);
        const checkout = await openSidebar();
        await checkout.increaseQuantity();

        expect(await checkout.isAmountInvalidVisible()).toBe(false);
        await component.createCheckoutSession();
        expect(
          mockPaymentService.startPrimaryCheckoutSession,
        ).toHaveBeenLastCalledWith(
          tierEventId,
          2,
          'tier_quarter',
          50,
          'light',
          undefined,
        );
      });

      it('asks for a higher amount on a $0.25 resale ticket', async () => {
        const pwyw = {
          id: 'tier_pwyw',
          name: 'Pay What You Want',
          pricing: {kind: 'range', minCents: 0, maxCents: 500},
        } as const;
        await loadTierEvent(
          {
            isSoldOut: true,
            resaleEnabled: true,
            resaleAvailable: 1,
            resaleTierIds: ['tier_pwyw'],
          },
          [pwyw],
        );
        const checkout = await openSidebar();
        await checkout.setCustomAmount('0.25');
        await fixture.whenStable();

        expect(component.isResalePurchase()).toBe(true);
        expect(await checkout.getAmountInvalidMessage()).toMatch(
          /\$0\.50.*higher amount/i,
        );
        await expect(component.createCheckoutSession()).rejects.toThrow(
          'Minimum card payment is $0.50',
        );
        expect(
          mockPaymentService.startResaleCheckoutSession,
        ).not.toHaveBeenCalled();
      });
    });

    it('says sales ended, not sold out, when every tier is stopped', async () => {
      await loadTierEvent(
        {isSoldOut: true, resaleEnabled: true},
        mockEvent.ticketTiers.map((tier) => ({...tier, salesStopped: true})),
      );

      const page = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );
      expect(await page.isSalesEndedBannerVisible()).toBe(true);
      expect(await page.isSoldOutBannerVisible()).toBe(false);
      expect(await page.isResaleNotifyButtonVisible()).toBe(true);
    });

    it('does not open a primary guest order for a resale purchase', async () => {
      userSubject.next(null);
      await loadTierEvent({
        isSoldOut: true,
        resaleEnabled: true,
        resaleAvailable: 1,
      });
      component.checkoutStore.setGuestSession('guest@example.com', 'tok_1');
      expect(component.isResalePurchase()).toBe(true);

      await expect(component.createCheckoutSession()).rejects.toThrow(
        /sign in/i,
      );
      expect(
        mockPaymentService.startGuestCheckoutSession,
      ).not.toHaveBeenCalled();
      expect(component.checkoutLocked()).toBe(false);
    });

    it('never sends a $0 resale purchase down the free-claim path', async () => {
      await loadTierEvent(
        {isSoldOut: true, resaleEnabled: true, resaleAvailable: 1},
        [
          {
            id: 'pwyc',
            name: 'Pay what you can',
            pricing: {kind: 'range', minCents: 0, maxCents: 2000},
          },
        ],
      );
      expect(component.isResalePurchase()).toBe(true);
      expect(component.totalAmount()).toBe(0);

      await component.onFreeTicketClaimed();

      expect(mockPaymentService.claimFreeTicket).not.toHaveBeenCalled();
      expect(component.paymentStatus()).toBe('idle');
      const checkout = await openSidebar();
      expect(await checkout.isFreeTicketVisible()).toBe(false);
      expect(await checkout.getAmountErrorText()).toMatch(/above \$0/i);

      async function openSidebar(): Promise<CheckoutSidebarHarness> {
        component.openPaymentSidebar(false);
        await fixture.whenStable();
        return TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          CheckoutSidebarHarness,
        );
      }
    });

    describe('an open checkout keeps the price it started with', () => {
      // The server charges the amount the order was opened with. Organizer
      // edits and inventory changes during checkout apply to later checkouts.
      function editTier(
        tierId: string,
        edit: Partial<EventDetail['ticketTiers'][number]>,
      ): EventDetail['ticketTiers'] {
        return mockEvent.ticketTiers.map((tier) =>
          tier.id === tierId ? {...tier, ...edit} : tier,
        );
      }

      async function openCheckout(): Promise<CheckoutSidebarHarness> {
        component.openPaymentSidebar(false);
        await fixture.whenStable();
        return TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          CheckoutSidebarHarness,
        );
      }

      /** Starts a paid session the way the buyer does: the Stripe button. */
      async function startSession(
        checkout: CheckoutSidebarHarness,
      ): Promise<void> {
        await checkout.clickStripePayButton();
        await fixture.whenStable();
        expect(component.activeCheckoutSessionId()).not.toBeNull();
      }

      it('keeps the Stripe form, amount, and total when the organizer raises a range minimum', async () => {
        await loadTierEvent();
        const checkout = await openCheckout();
        await checkout.selectTier('notaflof');
        await checkout.setCustomAmount('6');
        await checkout.increaseQuantity();
        await startSession(checkout);
        expect(
          mockPaymentService.startPrimaryCheckoutSession,
        ).toHaveBeenLastCalledWith(
          tierEventId,
          2,
          'notaflof',
          1200,
          'light',
          undefined,
        );

        await pushTiers(
          editTier('notaflof', {
            pricing: {kind: 'range', minCents: 2000, maxCents: 3000},
          }),
        );

        expect(await checkout.isStripePaymentVisible()).toBe(true);
        expect(await checkout.isAmountInvalidVisible()).toBe(false);
        expect(await checkout.getAmountErrorText()).toBeNull();
        expect(await checkout.getUnitPriceText()).toBe('$6.00');
        expect(await checkout.getTotalText()).toBe('$12.00');
        expect(await checkout.getTierPriceLabel('notaflof')).toBe('$5-$10');
      });

      it('keeps the total of a repriced fixed tier and never offers the free claim', async () => {
        await loadTierEvent();
        const checkout = await openCheckout();
        await startSession(checkout);

        await pushTiers(
          editTier('regular', {pricing: {kind: 'fixed', priceCents: 1500}}),
        );
        expect(await checkout.getTierPriceText('regular')).toBe('$10.00');
        expect(await checkout.getTotalText()).toBe('$10.00');

        await pushTiers(
          editTier('regular', {pricing: {kind: 'fixed', priceCents: 0}}),
        );
        expect(await checkout.isFreeTicketVisible()).toBe(false);
        expect(await checkout.isStripePaymentVisible()).toBe(true);
        expect(await checkout.getTotalText()).toBe('$10.00');

        // Completing the mock payment still confirms a paid order.
        await checkout.clickStripePayButton();
        await fixture.whenStable();
        expect(await checkout.getHostText()).toContain('payment went through');
        expect(mockPaymentService.claimFreeTicket).not.toHaveBeenCalled();
      });

      it('stays a one-ticket resale purchase when primary stock reopens', async () => {
        await loadTierEvent();
        const checkout = await openCheckout();
        await checkout.increaseQuantity();
        await checkout.increaseQuantity();
        await pushAvailability({
          isSoldOut: true,
          remainingTickets: 0,
          resaleEnabled: true,
          resaleAvailable: 1,
        });
        expect(await checkout.getHostText()).toContain('Resale Purchase');
        await startSession(checkout);
        expect(
          mockPaymentService.startResaleCheckoutSession,
        ).toHaveBeenLastCalledWith(
          tierEventId,
          'regular',
          1000,
          'light',
          undefined,
        );

        await pushAvailability({});

        expect(await checkout.getHostText()).toContain('Resale Purchase');
        expect(await checkout.getQuantity()).toBeNull();
        expect(await checkout.getTotalText()).toBe('$10.00');
      });

      it('keeps the Stripe form when organizer payment setup turns incomplete', async () => {
        await loadTierEvent();
        const checkout = await openCheckout();
        await startSession(checkout);

        await pushEvent({organizerPaymentReady: false});

        expect(await checkout.isPaymentSetupIncomplete()).toBe(false);
        expect(await checkout.isStripePaymentVisible()).toBe(true);
        expect(await checkout.getTotalText()).toBe('$10.00');
      });

      it("does not show the buyer's tier as sold out or stopped mid-checkout", async () => {
        await loadTierEvent({tierRemaining: {regular: 2}});
        const checkout = await openCheckout();
        await checkout.increaseQuantity();
        await startSession(checkout);

        // The buyer's own hold is what uses the tier up.
        await pushAvailability({
          tierRemaining: {regular: 0},
          soldOutTierIds: ['regular'],
        });
        expect(await checkout.isTierSoldOut('regular')).toBe(false);
        expect(await checkout.isTierSelected('regular')).toBe(true);
        const notice = await checkout.getMaxTicketsNotice();
        expect(notice).toMatch(/\b2\b/);
        expect(notice).toContain('Regular');
        expect(await checkout.getTotalText()).toBe('$20.00');

        await pushTiers(stopTier('regular'));
        expect(await checkout.isTierSalesStopped('regular')).toBe(false);
        expect(await checkout.isStripePaymentVisible()).toBe(true);
        expect(await checkout.getTotalText()).toBe('$20.00');
      });

      it('prices the next checkout from live data once the buyer closes this one', async () => {
        await loadTierEvent();
        let checkout = await openCheckout();
        await startSession(checkout);
        await pushTiers(
          editTier('regular', {pricing: {kind: 'fixed', priceCents: 1500}}),
        );
        expect(await checkout.getTotalText()).toBe('$10.00');

        await checkout.close();
        await fixture.whenStable();
        checkout = await openCheckout();

        expect(await checkout.getTierPriceText('regular')).toBe('$15.00');
        expect(await checkout.getTotalText()).toBe('$15.00');
        await startSession(checkout);
        expect(
          mockPaymentService.startPrimaryCheckoutSession,
        ).toHaveBeenLastCalledWith(
          tierEventId,
          1,
          'regular',
          1500,
          'light',
          undefined,
        );
      });

      it('holds the price while the session is created, then prices the retry from live data if it fails', async () => {
        await loadTierEvent();
        const checkout = await openCheckout();
        let rejectSession!: (error: Error) => void;
        mockPaymentService.startPrimaryCheckoutSession.mockReturnValueOnce(
          new Promise((_resolve, reject) => {
            rejectSession = reject;
          }),
        );
        await checkout.clickStripePayButton();

        await pushTiers(
          editTier('regular', {pricing: {kind: 'fixed', priceCents: 1500}}),
        );
        expect(await checkout.getTotalText()).toBe('$10.00');

        rejectSession(new Error('stripe unavailable'));
        await waitForHarnessCondition(() => checkout.isRetryVisible(), {
          description: 'checkout retry after the failed session',
        });
        await checkout.clickRetry();
        await fixture.whenStable();

        expect(await checkout.getTotalText()).toBe('$15.00');
      });

      it('keeps free-claim copy when the organizer prices the tier mid-claim', async () => {
        const doors = {
          id: 'tier_doors',
          name: 'Doors',
          pricing: {kind: 'fixed', priceCents: 0},
        } as const;
        await loadTierEvent({}, [doors]);
        const checkout = await openCheckout();
        let resolveClaim!: (value: {success: boolean}) => void;
        mockPaymentService.claimFreeTicket.mockReturnValueOnce(
          new Promise((resolve) => {
            resolveClaim = resolve;
          }),
        );

        await checkout.claimFreeTicket();
        await pushTiers([
          {...doors, pricing: {kind: 'fixed', priceCents: 1000}},
        ]);
        resolveClaim({success: true});
        await fixture.whenStable();

        expect(mockPaymentService.claimFreeTicket).toHaveBeenCalledWith(
          tierEventId,
          1,
          'tier_doors',
        );
        const text = await checkout.getHostText();
        expect(text).toContain('your tickets are ready');
        expect(text).not.toContain('payment went through');
      });
    });
  });

  describe('checkout selection lock during session creation (m25)', () => {
    it('locks the priced selection the moment session creation starts and keeps it locked on success', async () => {
      await fixture.whenStable();
      expect(component.checkoutLocked()).toBe(false);

      let resolveSession!: (value: {
        orderId: string;
        stripeCheckoutSessionId: string;
        clientSecret: string;
        connectedAccountId: string | null;
      }) => void;
      mockPaymentService.startPrimaryCheckoutSession.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSession = resolve;
        }),
      );

      const pending = component.createCheckoutSession();
      // In-flight: the lock must engage before the session id lands, so the
      // buyer cannot drift quantity/tier/amount away from the opened order.
      expect(component.checkoutLocked()).toBe(true);
      expect(component.activeCheckoutSessionId()).toBeNull();

      resolveSession({
        orderId: 'order_123',
        stripeCheckoutSessionId: 'cs_123',
        clientSecret: 'secret_123',
        connectedAccountId: null,
      });
      await pending;

      // Still locked, now via the active session id.
      expect(component.checkoutLocked()).toBe(true);
      expect(component.activeCheckoutSessionId()).toBe('cs_123');
    });

    it('releases the lock when session creation fails so controls re-enable', async () => {
      await fixture.whenStable();

      mockPaymentService.startPrimaryCheckoutSession.mockRejectedValueOnce(
        new Error('stripe unavailable'),
      );

      await expect(component.createCheckoutSession()).rejects.toThrow(
        'stripe unavailable',
      );

      expect(component.checkoutLocked()).toBe(false);
      expect(component.activeCheckoutSessionId()).toBeNull();
    });
  });

  describe('free-claim guard for invalid amounts (m24)', () => {
    it('does not claim a free ticket when a below-min amount leaves a validation error', async () => {
      await fixture.whenStable();

      // Paid event, community tier, buyer entered $0 → below the $5 min: total
      // collapses to 0 but a validation error is set. The free-claim path must
      // refuse rather than hard-fail against the backend minimum.
      component.selectTier('notaflof');
      component.onCustomAmountInput('0');
      expect(component.amountError()).toBe('Minimum amount is $5.00');
      expect(component.totalAmount()).toBe(0);

      await component.onFreeTicketClaimed();

      expect(mockPaymentService.triggerRefresh).not.toHaveBeenCalled();
      expect(component.paymentStatus()).toBe('idle');
    });
  });

  describe('checkout settlement', () => {
    it('polls checkout status until the backend reports completion', async () => {
      vi.useFakeTimers();

      try {
        mockPaymentService.syncCheckoutSession.mockResolvedValueOnce({
          state: 'open',
        });
        mockPaymentService.getCheckoutStatus
          .mockResolvedValueOnce({state: 'open'})
          .mockResolvedValueOnce({state: 'open'})
          .mockResolvedValueOnce({state: 'completed'});

        component.activeOrderId.set('order_123');
        component.activeCheckoutSessionId.set('cs_123');

        const confirmation = component.onStripePaymentConfirmed();
        await Promise.resolve();
        await vi.runAllTimersAsync();
        await confirmation;

        expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledWith(
          'cs_123',
          undefined,
        );
        expect(mockPaymentService.triggerRefresh).toHaveBeenCalledTimes(1);
        expect(component.paymentStatus()).toBe('success');
        expect(component.paymentErrorMessage()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('enters checking synchronously on transient sync errors, retries with backoff, and transitions to success once sync recovers', async () => {
      await fixture.whenStable();
      vi.useFakeTimers();

      try {
        mockPaymentService.getCheckoutStatus.mockResolvedValue({state: 'open'});
        mockPaymentService.syncCheckoutSession
          .mockRejectedValueOnce(new Error('Action timed out'))
          .mockRejectedValueOnce(new Error('Transient network failure'))
          .mockResolvedValueOnce({state: 'completed'});

        component.activeOrderId.set('order_123');
        component.activeCheckoutSessionId.set('cs_123');

        const confirmation = component.onStripePaymentConfirmed();
        expect(component.paymentStatus()).toBe('checking');

        // Flush the first rejection; buyer must stay in checking, never error.
        await Promise.resolve();
        await Promise.resolve();
        expect(component.paymentStatus()).toBe('checking');

        await vi.runAllTimersAsync();
        await confirmation;

        expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledTimes(3);
        expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledWith(
          'cs_123',
          undefined,
        );
        expect(component.paymentStatus()).toBe('success');
        expect(component.paymentErrorMessage()).toBeNull();
        expect(mockPaymentService.triggerRefresh).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('transitions to success and stops retrying when the reactive getCheckoutStatus subscription pushes completed', async () => {
      type OnUpdate = (
        queryRef: unknown,
        args: Record<string, unknown>,
        onData: (data: unknown) => void,
      ) => () => void;
      let emitCheckoutStatus: ((data: unknown) => void) | null = null;
      const baseOnUpdate =
        mockConvexClient.onUpdate.getMockImplementation() as OnUpdate;
      const statusAwareOnUpdate = vi
        .fn()
        .mockImplementation(
          (
            queryRef: unknown,
            args: Record<string, unknown>,
            onData: (data: unknown) => void,
          ) => {
            if ('orderId' in args) {
              emitCheckoutStatus = onData;
              emitAsync(onData, {
                orderId: args['orderId'],
                state: 'open',
                kind: 'primary',
                expiresAt: Date.now() + 60_000,
              });
              return () => void 0;
            }
            return baseOnUpdate(queryRef, args, onData);
          },
        );
      mockConvexClient.onUpdate = statusAwareOnUpdate;
      mockConvexClient.client.onUpdate = statusAwareOnUpdate;

      await fixture.whenStable();
      vi.useFakeTimers();

      try {
        mockPaymentService.getCheckoutStatus.mockResolvedValue({state: 'open'});
        mockPaymentService.syncCheckoutSession.mockResolvedValue({
          state: 'open',
        });

        component.activeOrderId.set('order_123');
        component.activeCheckoutSessionId.set('cs_123');

        const confirmation = component.onStripePaymentConfirmed();
        await vi.advanceTimersByTimeAsync(50);
        await fixture.whenStable();

        expect(component.paymentStatus()).toBe('checking');
        expect(emitCheckoutStatus).not.toBeNull();
        const syncCallsBeforePush =
          mockPaymentService.syncCheckoutSession.mock.calls.length;
        expect(syncCallsBeforePush).toBeGreaterThanOrEqual(1);

        emitCheckoutStatus!({
          orderId: 'order_123',
          state: 'completed',
          kind: 'primary',
          expiresAt: Date.now() + 60_000,
          completedAt: Date.now(),
        });
        await vi.advanceTimersByTimeAsync(50);
        await fixture.whenStable();

        await vi.runAllTimersAsync();
        await confirmation;

        expect(component.paymentStatus()).toBe('success');
        expect(mockPaymentService.triggerRefresh).toHaveBeenCalledTimes(1);
        expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledTimes(
          syncCallsBeforePush,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('transitions to unconfirmed on backoff exhaustion or released status and re-triggers confirmation via CHECK PAYMENT STATUS', async () => {
      await fixture.whenStable();
      component.openPaymentSidebar(false);
      await fixture.whenStable();
      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );

      vi.useFakeTimers();
      try {
        mockPaymentService.getCheckoutStatus.mockResolvedValue({state: 'open'});
        mockPaymentService.syncCheckoutSession.mockResolvedValue({
          state: 'open',
        });

        component.activeOrderId.set('order_123');
        component.activeCheckoutSessionId.set('cs_123');

        // Exhaustion while still open -> unconfirmed (never error with TRY AGAIN).
        const firstAttempt = component.onStripePaymentConfirmed();
        await vi.runAllTimersAsync();
        await firstAttempt;
        await fixture.whenStable();

        expect(
          mockPaymentService.syncCheckoutSession.mock.calls.length,
        ).toBeGreaterThan(1);
        expect(component.paymentStatus()).toBe('unconfirmed');
        expect(await checkout.isUnconfirmedVisible()).toBe(true);
        expect(await checkout.isRetryVisible()).toBe(false);
        expect(mockPaymentService.triggerRefresh).not.toHaveBeenCalled();

        // Clicking CHECK PAYMENT STATUS re-enters checking; receiving released
        // without completion transitions back to unconfirmed (never error).
        const releasedSync = createDeferred<{
          state: 'completed' | 'released' | 'open';
        }>();
        mockPaymentService.syncCheckoutSession.mockClear();
        mockPaymentService.syncCheckoutSession.mockReturnValueOnce(
          releasedSync.promise,
        );
        mockPaymentService.getCheckoutStatus.mockResolvedValue({
          state: 'released',
        });

        await checkout.clickCheckPaymentStatus();
        expect(component.paymentStatus()).toBe('checking');

        releasedSync.resolve({state: 'released'});
        await vi.runAllTimersAsync();
        await fixture.whenStable();

        expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledWith(
          'cs_123',
          undefined,
        );
        expect(component.paymentStatus()).toBe('unconfirmed');
        expect(await checkout.isUnconfirmedVisible()).toBe(true);
        expect(await checkout.isRetryVisible()).toBe(false);

        // Clicking CHECK PAYMENT STATUS once backend settles -> transitions to success.
        mockPaymentService.syncCheckoutSession.mockClear();
        mockPaymentService.syncCheckoutSession.mockResolvedValueOnce({
          state: 'completed',
        });

        await checkout.clickCheckPaymentStatus();
        await vi.runAllTimersAsync();
        await fixture.whenStable();

        expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledWith(
          'cs_123',
          undefined,
        );
        expect(component.paymentStatus()).toBe('success');
        expect(mockPaymentService.triggerRefresh).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('aborts in-flight confirmation on destroy so stale callbacks do not mutate state or call triggerRefresh', async () => {
      const localFixture = TestBed.createComponent(EventDetailsComponent);
      const localComponent = localFixture.componentInstance;
      localFixture.componentRef.setInput('id', '1');
      await localFixture.whenStable();

      const syncDeferred = createDeferred<{
        state: 'completed' | 'released' | 'open';
      }>();
      mockPaymentService.syncCheckoutSession.mockReturnValueOnce(
        syncDeferred.promise,
      );

      localComponent.activeOrderId.set('order_123');
      localComponent.activeCheckoutSessionId.set('cs_123');

      const confirmation = localComponent.onStripePaymentConfirmed();
      expect(localComponent.paymentStatus()).toBe('checking');

      localFixture.destroy();

      syncDeferred.resolve({state: 'completed'});
      await confirmation;
      await Promise.resolve();

      expect(mockPaymentService.triggerRefresh).not.toHaveBeenCalled();
      expect(localComponent.paymentStatus()).not.toBe('success');
    });

    it('returns null and enters checking without an error screen when createCheckoutSession receives ORDER_PAYMENT_CONFIRMING', async () => {
      await fixture.whenStable();
      component.openPaymentSidebar(false);
      await fixture.whenStable();

      const syncDeferred = createDeferred<{
        state: 'completed' | 'released' | 'open';
      }>();
      mockPaymentService.getCheckoutStatus.mockResolvedValue({state: 'open'});
      mockPaymentService.syncCheckoutSession.mockReturnValueOnce(
        syncDeferred.promise,
      );
      const confirmingCause = new ConvexError({
        code: 'ORDER_PAYMENT_CONFIRMING',
        orderId: 'order_existing_456',
        stripeCheckoutSessionId: 'cs_existing_456',
      });
      mockPaymentService.startPrimaryCheckoutSession.mockRejectedValueOnce(
        new Error('Payment is being confirmed.', {cause: confirmingCause}),
      );

      const session = await component.createCheckoutSession();

      expect(session).toBeNull();
      expect(component.paymentStatus()).toBe('checking');
      expect(component.paymentErrorMessage()).toBeNull();
      expect(component.activeOrderId()).toBe('order_existing_456');
      expect(component.activeCheckoutSessionId()).toBe('cs_existing_456');
      expect(mockPaymentService.syncCheckoutSession).toHaveBeenCalledWith(
        'cs_existing_456',
        undefined,
      );

      syncDeferred.resolve({state: 'completed'});
      await fixture.whenStable();

      expect(component.paymentStatus()).toBe('success');
      expect(mockPaymentService.triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('surfaces the prior-purchase card on EXISTING_PAID_ORDER and passes acknowledgedPaidOrderId on retry', async () => {
      await fixture.whenStable();
      component.openPaymentSidebar(false);
      await fixture.whenStable();
      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );

      const completedAt = Date.UTC(2030, 5, 15, 18, 0, 0);
      const existingCause = new ConvexError({
        code: 'EXISTING_PAID_ORDER',
        orderId: 'order_prior_789',
        quantity: 2,
        completedAt,
      });
      mockPaymentService.startPrimaryCheckoutSession.mockRejectedValueOnce(
        new Error('You already bought tickets for this event.', {
          cause: existingCause,
        }),
      );

      const first = await component.createCheckoutSession();
      await fixture.whenStable();

      expect(first).toBeNull();
      expect(component.paymentStatus()).toBe('idle');
      expect(component.checkoutLocked()).toBe(false);
      expect(await checkout.getPriorPurchaseText()).toMatch(
        /You purchased 2 tickets on /i,
      );
      expect(await checkout.hasPriorPurchaseTicketsLink()).toBe(true);

      const second = await component.createCheckoutSession();
      expect(second?.clientSecret).toBe('secret_123');
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).toHaveBeenNthCalledWith(
        2,
        '1',
        1,
        'regular',
        1000,
        'light',
        'order_prior_789',
      );
    });

    it('pre-acknowledges availability.latestPaidOrder when opening the checkout sidebar', async () => {
      const priorEventId = 'prior-paid-order-event';
      eventDocsById.set(priorEventId, {
        ...mockEvent,
        _id: priorEventId,
      } as unknown as EventDetail);
      availabilityByEventId.set(priorEventId, {
        ...defaultAvailability,
        latestPaidOrder: {
          orderId: 'order_known_321' as Id<'ticket_orders'>,
          quantity: 1,
          completedAt: Date.UTC(2030, 5, 10, 12, 0, 0),
        },
      });

      fixture.componentRef.setInput('id', priorEventId);
      await fixture.whenStable();

      component.openPaymentSidebar(false);
      await fixture.whenStable();
      const checkout = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CheckoutSidebarHarness,
      );
      expect(await checkout.getPriorPurchaseText()).toMatch(
        /You purchased 1 ticket on /i,
      );

      const result = await component.createCheckoutSession();
      expect(result?.clientSecret).toBe('secret_123');
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).toHaveBeenCalledWith(
        priorEventId,
        1,
        'regular',
        1000,
        'light',
        'order_known_321',
      );
    });
  });

  describe('guest checkout fork', () => {
    const publicEvent = {
      ...mockEvent,
      _id: 'public-event-1',
      visibility: 'public' as const,
    } as unknown as EventDetail;

    beforeEach(async () => {
      eventDocsById.set('public-event-1', publicEvent);
      availabilityByEventId.set('public-event-1', {...defaultAvailability});
    });

    it('shows the friendly payment copy when guest session initiation fails, never the redacted prod message', async () => {
      // In production Convex redacts error.message to "Server Error" for ALL
      // errors (ConvexError included) — only error.data carries the payload.
      const prodShapedError = new ConvexError({
        code: 'RATE_LIMITED',
        message: 'raw backend diagnostic',
      });
      prodShapedError.message =
        '[CONVEX A(guest_sessions/actions:initiateGuestSession)] [Request ID: b01719d1c01ff47a] Server Error\n  Called by client';
      mockPaymentService.initiateGuestSession.mockRejectedValueOnce(
        prodShapedError,
      );

      await component.onGuestEmailCollected('buyer@example.com');

      expect(component.paymentStatus()).toBe('error');
      expect(component.paymentErrorMessage()).toBe(
        'Too many attempts, try again later',
      );
      expect(component.paymentErrorMessage()).not.toContain('Server Error');
    });

    it('does not show guest option for authenticated users', async () => {
      // Default setup has authenticated user
      userSubject.next({_id: 'u1', name: 'Test User'});
      mockAuthService.user = () => ({_id: 'u1', name: 'Test User'});

      fixture.componentRef.setInput('id', 'public-event-1');
      await fixture.whenStable();

      const compiled = fixture.nativeElement as HTMLElement;
      const guestOptions = compiled.querySelector(
        '[data-testid="guest-checkout-options"]',
      );
      expect(guestOptions).toBeNull();

      const loginToPurchase = compiled.querySelector(
        '[data-testid="login-to-purchase"]',
      );
      expect(loginToPurchase).toBeNull();
    });

    it('allows unauthenticated users on public events to open checkout sidebar', async () => {
      userSubject.next(null);
      mockAuthService.user = () => null;

      fixture.componentRef.setInput('id', 'public-event-1');
      await fixture.whenStable();

      // canBuyTickets should be true for public events even without auth
      expect(component.canBuyTickets()).toBe(true);
    });

    describe('as a guest', () => {
      beforeEach(() => {
        userSubject.next(null);
        mockAuthService.user = () => null;
        mockAuthService.email = () => null;
        mockAuthService.isAuthenticated = () => false;
      });

      async function openAsGuest(): Promise<CheckoutSidebarHarness> {
        fixture.componentRef.setInput('id', 'public-event-1');
        await fixture.whenStable();
        return reopen();
      }

      async function reopen(): Promise<CheckoutSidebarHarness> {
        component.openPaymentSidebar(false);
        await fixture.whenStable();
        return TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          CheckoutSidebarHarness,
        );
      }

      async function close(): Promise<void> {
        component.closePaymentSidebar();
        await fixture.whenStable();
      }

      async function submitEmail(
        checkout: CheckoutSidebarHarness,
        email: string,
      ): Promise<void> {
        await checkout.setGuestEmail(email);
        await checkout.submitGuestEmail();
      }

      function lastAvailabilityArgs(): Record<string, unknown> | undefined {
        return (mockConvexClient.onUpdate.mock.calls as unknown[][])
          .map((call) => call[1] as Record<string, unknown>)
          .filter((args) => 'eventId' in args)
          .at(-1);
      }

      it('sends its guest session to availability and keeps it after checkout closes', async () => {
        const checkout = await openAsGuest();
        expect(lastAvailabilityArgs()).not.toHaveProperty('guestSessionToken');

        await submitEmail(checkout, 'buyer@example.com');
        await fixture.whenStable();
        expect(lastAvailabilityArgs()).toMatchObject({
          eventId: 'public-event-1',
          guestSessionToken: 'guest_session_123',
        });

        await close();
        expect(lastAvailabilityArgs()).toMatchObject({
          guestSessionToken: 'guest_session_123',
        });
      });

      it('keeps the page up while availability reloads for the guest session', async () => {
        type OnUpdate = (
          queryRef: unknown,
          args: Record<string, unknown>,
          onData: (data: unknown) => void,
        ) => () => void;
        const answer =
          mockConvexClient.onUpdate.getMockImplementation() as OnUpdate;
        // The availability query for the guest session never answers.
        mockConvexClient.onUpdate.mockImplementation(
          (queryRef: unknown, args: Record<string, unknown>, onData) =>
            'guestSessionToken' in args
              ? () => void 0
              : answer(queryRef, args, onData as (data: unknown) => void),
        );
        const checkout = await openAsGuest();

        await submitEmail(checkout, 'buyer@example.com');
        await fixture.whenStable();

        const page = await TestbedHarnessEnvironment.harnessForFixture(
          fixture,
          EventDetailsHarness,
        );
        expect(lastAvailabilityArgs()).toHaveProperty('guestSessionToken');
        expect(await page.isEventTitleVisible()).toBe(true);
        expect(await checkout.isGuestEmailFormVisible()).toBe(false);
      });

      it('blocks a second submit while the first is pending', async () => {
        const pending = createDeferred<{sessionToken: string}>();
        mockPaymentService.initiateGuestSession.mockReturnValueOnce(
          pending.promise,
        );
        const checkout = await openAsGuest();

        await submitEmail(checkout, 'buyer@example.com');
        expect(await checkout.isGuestEmailContinueDisabled()).toBe(true);
        await checkout.submitGuestEmail();

        expect(mockPaymentService.initiateGuestSession).toHaveBeenCalledTimes(
          1,
        );
        pending.resolve({sessionToken: 'token_1'});
        await fixture.whenStable();
      });

      it('lets a reopened checkout submit and ignores the answer to the old request', async () => {
        const stale = createDeferred<{sessionToken: string}>();
        mockPaymentService.initiateGuestSession
          .mockReturnValueOnce(stale.promise)
          .mockResolvedValueOnce({sessionToken: 'token_new'});
        let checkout = await openAsGuest();
        await submitEmail(checkout, 'old@example.com');
        await close();

        checkout = await reopen();
        await checkout.setGuestEmail('new@example.com');
        expect(await checkout.isGuestEmailContinueDisabled()).toBe(false);
        await checkout.submitGuestEmail();
        await fixture.whenStable();
        expect(component.guestEmail()).toBe('new@example.com');

        stale.resolve({sessionToken: 'token_old'});
        await fixture.whenStable();

        expect(component.guestEmail()).toBe('new@example.com');
        expect(component.guestSessionToken()).toBe('token_new');
        expect(lastAvailabilityArgs()).toMatchObject({
          guestSessionToken: 'token_new',
        });
      });

      it('does not show the error of a request from a closed checkout', async () => {
        const stale = createDeferred<{sessionToken: string}>();
        mockPaymentService.initiateGuestSession.mockReturnValueOnce(
          stale.promise,
        );
        const checkout = await openAsGuest();
        await submitEmail(checkout, 'old@example.com');
        await close();
        await reopen();

        stale.reject(new Error('network down'));
        await fixture.whenStable();

        expect(component.paymentStatus()).toBe('idle');
        expect(component.paymentErrorMessage()).toBeNull();
        expect(await checkout.isGuestEmailFormVisible()).toBe(true);
        expect(await checkout.isGuestEmailContinueDisabled()).toBe(false);
      });

      it('asks for more tickets instead of opening a $0.25 guest order', async () => {
        eventDocsById.set('public-event-1', {
          ...publicEvent,
          ticketTiers: [
            {
              id: 'tier_quarter',
              name: 'Quarter',
              pricing: {kind: 'fixed', priceCents: 25},
            },
          ],
        } as unknown as EventDetail);
        const checkout = await openAsGuest();
        await submitEmail(checkout, 'buyer@example.com');
        await fixture.whenStable();

        expect(await checkout.getAmountInvalidMessage()).toMatch(
          /\$0\.50.*at least 2 tickets/i,
        );
        await expect(component.createCheckoutSession()).rejects.toThrow(
          'Minimum card payment is $0.50',
        );
        expect(
          mockPaymentService.startGuestCheckoutSession,
        ).not.toHaveBeenCalled();
      });
    });
  });

  describe('rejected organizer access', () => {
    const rejectedPublicEvent = {
      ...mockEvent,
      _id: 'rejected-public-1',
      organizerId: 'org-rejected',
      visibility: 'public' as const,
    } as unknown as EventDetail;

    beforeEach(async () => {
      eventDocsById.set('rejected-public-1', rejectedPublicEvent);
      availabilityByEventId.set('rejected-public-1', {...defaultAvailability});
      mockAppsService.getMyApplicationForOrganizer.mockResolvedValue({
        status: 'rejected',
      });
    });

    it('allows rejected users to purchase public events because backend policy is open access', async () => {
      const rejectedFixture = TestBed.createComponent(EventDetailsComponent);
      const rejectedComponent = rejectedFixture.componentInstance;

      rejectedFixture.componentRef.setInput('id', 'rejected-public-1');
      await rejectedFixture.whenStable();

      expect(mockAppsService.getMyApplicationForOrganizer).toHaveBeenCalledWith(
        'org-rejected',
      );
      expect(rejectedComponent.applicationStatus()).toBe('rejected');
      expect(rejectedComponent.canBuyTickets()).toBe(true);

      const compiled = rejectedFixture.nativeElement as HTMLElement;
      expect(
        compiled.querySelector('[data-testid="get-tickets-button"]'),
      ).not.toBeNull();

      rejectedFixture.destroy();
    });
  });

  describe('public_viewable event', () => {
    const publicViewableEvent = {
      ...mockEvent,
      _id: 'pv-event-1',
      visibility: 'public_viewable' as const,
    } as unknown as EventDetail;
    const seededGatedEvent = {
      ...mockEvent,
      _id: 'concrete-wax-seeded',
      title: 'Concrete & Wax',
      visibility: 'public_viewable' as const,
    } as unknown as EventDetail;

    beforeEach(async () => {
      eventDocsById.set('pv-event-1', publicViewableEvent);
      availabilityByEventId.set('pv-event-1', {
        ...defaultAvailability,
        purchaseAccess: {allowed: false},
      });
      eventDocsById.set('concrete-wax-seeded', seededGatedEvent);
      availabilityByEventId.set('concrete-wax-seeded', {
        ...defaultAvailability,
        purchaseAccess: {allowed: false},
      });
    });

    it('should NOT show guest checkout options for unauthenticated users', async () => {
      // Unauthenticated: trust query is skipped (no user._id) → trustResult = null → canBuyTickets = false
      userSubject.next(null);
      mockAuthService.user = () => null;

      fixture.componentRef.setInput('id', 'pv-event-1');
      await fixture.whenStable();

      const compiled = fixture.nativeElement as HTMLElement;
      const guestOptions = compiled.querySelector(
        '[data-testid="guest-checkout-options"]',
      );
      expect(guestOptions).toBeNull();
    });

    it('should keep authenticated untrusted users out of checkout on the seeded gated event path', async () => {
      userSubject.next({_id: 'u1', name: 'Test User'});
      mockAuthService.user = () => ({_id: 'u1', name: 'Test User'});

      mockConvexClient.client.onUpdate.mockImplementation(
        (queryRef, args, onData: (data: unknown) => void) => {
          void queryRef;
          const typedArgs = args as Record<string, string>;

          if ('id' in typedArgs) {
            const eventId = typedArgs.id;
            emitAsync(
              onData,
              eventDocsById.get(eventId) ?? eventDocsById.get('1') ?? null,
            );
            return () => void 0;
          }

          if ('eventId' in typedArgs) {
            const eventId = typedArgs.eventId;
            emitAsync(onData, availabilityByEventId.get(eventId) ?? null);
            return () => void 0;
          }

          if (
            'organizerId' in typedArgs &&
            !('eventId' in typedArgs) &&
            !('id' in typedArgs)
          ) {
            emitAsync(onData, {trusted: false, source: 'direct', via: null});
            return () => void 0;
          }

          emitAsync(onData, null);
          return () => void 0;
        },
      );

      fixture.componentRef.setInput('id', 'concrete-wax-seeded');
      fixture.componentRef.setInput('buy', 'true');
      await fixture.whenStable();

      expect(component.canBuyTickets()).toBe(false);
      expect(component.isPaymentSidebarOpen()).toBe(false);
      expect(
        mockPaymentService.startPrimaryCheckoutSession,
      ).not.toHaveBeenCalled();

      const compiled = fixture.nativeElement as HTMLElement;
      const vettingMsg =
        compiled.querySelector('[class*="Vetting"]') ??
        Array.from(compiled.querySelectorAll('div')).find((el) =>
          el.textContent?.includes('Vetting Required'),
        );
      expect(vettingMsg).toBeTruthy();
      expect(vettingMsg?.textContent).toContain('Vetting Required');
    });

    it('should show sign in for pricing text for unauthenticated users', async () => {
      // Unauthenticated on public_viewable: canBuyTickets() = false (early auth short-circuit),
      // so the !canBuyTickets() branch renders the "Sign in for pricing" link.
      userSubject.next(null);
      mockAuthService.user = () => null;

      fixture.componentRef.setInput('id', 'pv-event-1');
      await fixture.whenStable();

      const compiled = fixture.nativeElement as HTMLElement;
      const buttonText = compiled.textContent;
      expect(buttonText).toContain('Sign in for pricing');
    });
  });

  describe('paused ticket sales banner', () => {
    beforeEach(() => {
      availabilityByEventId.set('paused-event', {
        totalTickets: 100,
        soldCount: 0,
        remainingTickets: 100,
        ticketSalesStatus: 'paused',
        isSoldOut: false,
        userTicketCount: 0,
        purchaseAccess: {allowed: true, source: 'direct'},
      });
      eventDocsById.set('paused-event', {
        ...mockEvent,
        _id: 'paused-event',
      } as unknown as EventDetail);
    });

    it('includes explanatory text in the paused sales banner', async () => {
      fixture.componentRef.setInput('id', 'paused-event');
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
      );
      const text = await harness.getPausedSalesBannerText();
      expect(text).toContain('Ticket Sales Are Paused');
    });
  });

  describe('trustQuery account-switch isolation', () => {
    it('masks prior-account trust result across direct u1 -> u2 switch and first-response errors', async () => {
      fixture.destroy();

      const userSignal = signal<{_id: string; name: string} | null>({
        _id: 'u1',
        name: 'First User',
      });
      mockAuthService.user = userSignal;

      const privateEvent = {
        ...mockEvent,
        _id: 'private-event',
        visibility: 'private',
        organizerId: 'org1',
      } as unknown as EventDetail;
      eventDocsById.set('private-event', privateEvent);
      availabilityByEventId.set('private-event', {
        ...defaultAvailability,
        purchaseAccess: {allowed: false},
      });

      const firstTrustUnsubscribe = vi.fn();
      let trustSubscribeCount = 0;
      let firstTrustOnData: ((data: unknown) => void) | undefined;
      let secondTrustOnData: ((data: unknown) => void) | undefined;
      let secondTrustOnError: ((err: Error) => void) | undefined;

      const scopedOnUpdate = vi
        .fn()
        .mockImplementation(
          (
            _queryRef: unknown,
            args: unknown,
            onData: (data: unknown) => void,
            onError?: (err: Error) => void,
          ) => {
            const typedArgs = args as Record<string, string>;
            if ('id' in typedArgs) {
              emitAsync(onData, privateEvent);
              return () => void 0;
            }
            if ('eventId' in typedArgs) {
              emitAsync(onData, availabilityByEventId.get('private-event'));
              return () => void 0;
            }
            if (
              'organizerId' in typedArgs &&
              !('eventId' in typedArgs) &&
              !('id' in typedArgs)
            ) {
              trustSubscribeCount += 1;
              if (trustSubscribeCount === 1) {
                firstTrustOnData = onData;
                return firstTrustUnsubscribe;
              }
              secondTrustOnData = onData;
              secondTrustOnError = onError;
              return () => void 0;
            }
            emitAsync(onData, null);
            return () => void 0;
          },
        );
      mockConvexClient.onUpdate = scopedOnUpdate;
      mockConvexClient.client.onUpdate = scopedOnUpdate;

      const localFixture = TestBed.createComponent(EventDetailsComponent);
      localFixture.componentRef.setInput('id', 'private-event');
      await localFixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        localFixture,
        EventDetailsHarness,
      );

      expect(trustSubscribeCount).toBe(1);
      firstTrustOnData?.({trusted: true, source: 'direct', via: null});
      await localFixture.whenStable();

      expect(localFixture.componentInstance.trustResult()).toEqual({
        trusted: true,
        source: 'direct',
        via: null,
      });
      expect(await harness.isVettingNoticeVisible()).toBe(false);

      // Direct switch u1 -> u2 without passing through null
      userSignal.set({_id: 'u2', name: 'Second User'});
      expect(localFixture.componentInstance.trustResult()).toBeNull();
      await localFixture.whenStable();

      expect(firstTrustUnsubscribe).toHaveBeenCalledTimes(1);
      expect(trustSubscribeCount).toBe(2);
      expect(localFixture.componentInstance.trustResult()).toBeNull();

      // Error on first u2 response keeps u1's trusted result hidden
      secondTrustOnError?.(new Error('transient trust error'));
      await localFixture.whenStable();
      expect(localFixture.componentInstance.trustResult()).toBeNull();

      // Success for u2 unmasks u2's untrusted result and shows vetting notice
      secondTrustOnData?.({trusted: false, source: null, via: null});
      await localFixture.whenStable();

      expect(localFixture.componentInstance.trustResult()).toEqual({
        trusted: false,
        source: null,
        via: null,
      });
      expect(await harness.isVettingNoticeVisible()).toBe(true);
      localFixture.destroy();
    });
  });
});
