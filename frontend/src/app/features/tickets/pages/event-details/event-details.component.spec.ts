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
      zDescription:
        'This community has not shared a direct contact method yet.',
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
      ).toHaveBeenLastCalledWith(tierEventId, 1, 'regular', 1000, 'light');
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
      ).toHaveBeenLastCalledWith(tierEventId, 1, 'regular', 1000, 'light');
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
      expect(await checkout.getAmountInvalidMessage()).toBe(
        'No tiers are available',
      );
      await expect(component.createCheckoutSession()).rejects.toThrow(
        'No tiers are available',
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
      ).toHaveBeenLastCalledWith(tierEventId, 1, 'supporter', 4000, 'light');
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
          expect(text).not.toContain('Ticket claimed.');
          expect(text).not.toContain('Payment successful.');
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
        expect(await checkout.getAmountInvalidMessage()).toBe(
          'Minimum card payment is $0.50. Choose at least 2 tickets',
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
        ).toHaveBeenLastCalledWith(tierEventId, 2, 'tier_quarter', 50, 'light');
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
        expect(await checkout.getAmountInvalidMessage()).toBe(
          'Minimum card payment is $0.50. Choose a higher amount',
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
        'Sign in to buy a resale ticket',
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
      expect(await checkout.getAmountErrorText()).toBe(
        'Resale tickets need an amount above $0',
      );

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
        ).toHaveBeenLastCalledWith(tierEventId, 2, 'notaflof', 1200, 'light');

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
        expect(await checkout.getHostText()).toContain('Payment successful.');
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
        ).toHaveBeenLastCalledWith(tierEventId, 'regular', 1000, 'light');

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
        expect(await checkout.getHostText()).toContain(
          'Only 2 left in the Regular tier.',
        );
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
        ).toHaveBeenLastCalledWith(tierEventId, 1, 'regular', 1500, 'light');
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
        expect(text).toContain('Ticket claimed.');
        expect(text).not.toContain('Payment successful.');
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

        expect(await checkout.getAmountInvalidMessage()).toBe(
          'Minimum card payment is $0.50. Choose at least 2 tickets',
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
      expect(text).toContain('Sales temporarily paused by the organizer');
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

  describe('vetted-only tiers on a public event', () => {
    const gatedEventId = 'vetted-tiers-test';
    const OPEN = {
      id: 'regular',
      name: 'Regular',
      pricing: {kind: 'fixed' as const, priceCents: 1000},
    };
    const MEMBERS = {
      id: 'members',
      name: 'Members',
      pricing: {kind: 'fixed' as const, priceCents: 0},
      visibility: 'public_viewable' as const,
    };
    const VIP = {
      id: 'vip',
      name: 'VIP',
      pricing: {kind: 'fixed' as const, priceCents: 5000},
      visibility: 'private' as const,
    };
    let emitAvailability: ((data: unknown) => void) | null;
    let emitEvent: ((data: unknown) => void)[];

    beforeEach(() => {
      // The sidebar's sign-in links rebuild the return URL with the router.
      Object.assign(mockRouter, {
        parseUrl: vi.fn(() => ({queryParams: {}})),
      });
    });

    function asSignedOut(): void {
      userSubject.next(null);
      mockAuthService.user = () => null;
      mockAuthService.isAuthenticated = () => false;
      mockAuthService.email = () => null;
    }

    async function loadGatedEvent(
      ticketTiers: unknown[],
      availability: Partial<AvailabilityForEventDetails> = {},
      visibility: 'public' | 'public_viewable' = 'public',
    ): Promise<void> {
      emitAvailability = null;
      emitEvent = [];
      const doc = {
        ...mockEvent,
        _id: gatedEventId,
        visibility,
        organizer: {
          _id: 'org1',
          name: 'Void Collective',
          slug: 'void-collective',
        },
        ticketTiers,
      } as unknown as EventDetail;
      const initialAvailability = {
        ...defaultAvailability,
        purchaseAccess: {allowed: true, source: 'open_access' as const},
        ...availability,
      };
      const liveOnUpdate = vi
        .fn()
        .mockImplementation(
          (queryRef, args, onData: (data: unknown) => void) => {
            void queryRef;
            const typedArgs = args as Record<string, string>;
            if ('id' in typedArgs) {
              emitEvent.push(onData);
              emitAsync(onData, doc);
            } else if ('eventId' in typedArgs) {
              emitAvailability = onData;
              emitAsync(onData, initialAvailability);
            } else {
              emitAsync(onData, null);
            }
            return () => void 0;
          },
        );
      mockConvexClient.onUpdate = liveOnUpdate;
      mockConvexClient.client.onUpdate = liveOnUpdate;
      fixture.componentRef.setInput('id', gatedEventId);
      await fixture.whenStable();
    }

    async function pushGatedAvailability(
      availability: Partial<AvailabilityForEventDetails>,
    ): Promise<void> {
      expect(emitAvailability).not.toBeNull();
      emitAvailability!({
        ...defaultAvailability,
        purchaseAccess: {allowed: true, source: 'open_access'},
        ...availability,
      });
      await fixture.whenStable();
    }

    async function pushGatedTiers(ticketTiers: unknown[]): Promise<void> {
      const doc = {
        ...mockEvent,
        _id: gatedEventId,
        visibility: 'public',
        ticketTiers,
      };
      for (const emit of emitEvent) emit(doc);
      await fixture.whenStable();
    }

    async function pageHarness(): Promise<EventDetailsHarness> {
      return TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventDetailsHarness,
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

    describe('signed out', () => {
      beforeEach(() => asSignedOut());

      it('lets a guest buy the open tier and shows the locked one with one sign-in step', async () => {
        await loadGatedEvent([OPEN, MEMBERS], {lockedTierIds: ['members']});
        const page = await pageHarness();

        expect(await page.isGetTicketsButtonVisible()).toBe(true);
        expect(await page.isVettedTiersGateVisible()).toBe(false);

        const checkout = await openCheckout();
        expect(await checkout.isGuestEmailStepVisible()).toBe(true);
        expect(await checkout.isGuestVettedHintVisible()).toBe(true);

        await component.onGuestEmailCollected('guest@example.com');
        await fixture.whenStable();

        expect(await checkout.getTierNames()).toEqual(['Regular', 'Members']);
        expect(await checkout.isTierSelected('regular')).toBe(true);
        expect(await checkout.isTierVettedLocked('members')).toBe(true);
        expect(await checkout.getTierPriceText('members')).toBe('Free');
        expect(await checkout.getLockedTiersNoteText()).toBe(
          'the Members rate is for vetted community members',
        );
        expect(await checkout.countVettingSignInLinks()).toBe(1);

        await checkout.selectTier('members');
        await fixture.whenStable();
        expect(component.selectedTier()?.id).toBe('regular');

        await component.createCheckoutSession();
        expect(
          mockPaymentService.startGuestCheckoutSession,
        ).toHaveBeenLastCalledWith(
          gatedEventId,
          1,
          'regular',
          1000,
          'guest_session_123',
          'light',
          false,
        );
      });

      it('shows a sign-in gate instead of a buy button when every tier is vetted-only', async () => {
        await loadGatedEvent([MEMBERS], {lockedTierIds: ['members']});
        const page = await pageHarness();

        expect(component.canBuyTickets()).toBe(false);
        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.isSoldOutBannerVisible()).toBe(false);
        expect(await page.isVettedTiersGateVisible()).toBe(true);
        expect(await page.getVettedTiersGateMessage()).toBe(
          'the Members rate is for vetted community members',
        );
        expect(await page.getVettedTiersGateStep()).toBe('sign-in');

        await page.clickVettedTiersGateSignIn();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/login'], {
          queryParams: {returnUrl: '/events/1?buy=true&source=sidebar#details'},
        });
      });

      it('does not open checkout from buy=true when every tier is vetted-only', async () => {
        fixture.componentRef.setInput('buy', 'true');
        await loadGatedEvent([MEMBERS], {lockedTierIds: ['members']});

        expect(component.isPaymentSidebarOpen()).toBe(false);
      });
    });

    describe('signed in, not vetted', () => {
      it('notes the locked tier once, with apply for vetting, next to the open tier', async () => {
        await loadGatedEvent([OPEN, MEMBERS], {lockedTierIds: ['members']});
        const checkout = await openCheckout();

        expect(await checkout.isTierVettedLocked('members')).toBe(true);
        expect(await checkout.countApplyForVettingLinks()).toBe(1);
      });

      it('points to vetting with this community when every tier is vetted-only', async () => {
        await loadGatedEvent([MEMBERS], {lockedTierIds: ['members']});
        const page = await pageHarness();

        expect(await page.getVettedTiersGateStep()).toBe('apply');
      });

      it('says the application is in review instead of offering to apply again', async () => {
        mockAppsService.getMyApplicationForOrganizer.mockResolvedValue({
          status: 'pending',
        });
        await loadGatedEvent([MEMBERS], {lockedTierIds: ['members']});
        const page = await pageHarness();

        expect(await page.getVettedTiersGateStep()).toBe('pending');
      });

      it('does not call the event sold out while vetted-only tickets remain', async () => {
        await loadGatedEvent([OPEN, MEMBERS], {
          lockedTierIds: ['members'],
          soldOutTierIds: ['regular'],
        });
        const page = await pageHarness();

        expect(await page.isSoldOutBannerVisible()).toBe(false);
        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.getVettedTiersGateMessage()).toBe(
          'the Regular rate is sold out; the Members rate is still on sale for vetted community members',
        );
        expect(await page.getVettedTiersGateStep()).toBe('apply');
      });

      it('says open sales ended when the open tier is stopped', async () => {
        await loadGatedEvent([{...OPEN, salesStopped: true}, MEMBERS], {
          lockedTierIds: ['members'],
        });
        const page = await pageHarness();

        expect(await page.isSalesEndedBannerVisible()).toBe(false);
        expect(await page.getVettedTiersGateMessage()).toBe(
          'the Regular rate is no longer on sale; the Members rate is still on sale for vetted community members',
        );
      });

      it('calls the event sold out once the vetted-only tier is gone too', async () => {
        await loadGatedEvent([OPEN, MEMBERS], {
          lockedTierIds: ['members'],
          soldOutTierIds: ['regular', 'members'],
          remainingTickets: 0,
          isSoldOut: true,
        });
        const page = await pageHarness();

        expect(await page.isSoldOutBannerVisible()).toBe(true);
        expect(await page.isVettedTiersGateVisible()).toBe(false);
      });

      it('moves the buyer off a tier that becomes locked while they choose', async () => {
        await loadGatedEvent([OPEN, MEMBERS]);
        component.openPaymentSidebar(false);
        component.selectTier('members');
        await fixture.whenStable();
        expect(component.selectedTier()?.id).toBe('members');

        await pushGatedAvailability({lockedTierIds: ['members']});

        expect(component.selectedTier()?.id).toBe('regular');
        expect(component.totalAmount()).toBe(1000);
      });

      it('swaps the open checkout for the vetting panel when only locked tiers are left', async () => {
        await loadGatedEvent([OPEN, MEMBERS]);
        const checkout = await openCheckout();

        await pushGatedAvailability({
          lockedTierIds: ['members'],
          soldOutTierIds: ['regular'],
        });

        expect(component.selectedTier()).toBeNull();
        expect(await checkout.isVettingRequiredVisible()).toBe(true);
        expect(await checkout.getVettingRequiredMessage()).toBe(
          'the Regular rate is sold out; the Members rate is still on sale for vetted community members',
        );
        expect(await checkout.isFreeTicketVisible()).toBe(false);
        expect(await checkout.isStripePaymentVisible()).toBe(false);
      });

      it('explains a TIER_VETTED_ONLY rejection and lets the buyer retry on an open tier', async () => {
        await loadGatedEvent([
          OPEN,
          {...MEMBERS, pricing: {kind: 'fixed', priceCents: 2000}},
        ]);
        const checkout = await openCheckout();
        component.selectTier('members');
        await fixture.whenStable();

        const message =
          'That rate is for vetted community members. Choose another rate.';
        mockPaymentService.startPrimaryCheckoutSession.mockRejectedValueOnce(
          new Error(message),
        );
        await expect(component.createCheckoutSession()).rejects.toThrow(
          message,
        );
        component.onStripePaymentError(message);
        await pushGatedAvailability({lockedTierIds: ['members']});

        expect(component.paymentStatus()).toBe('error');
        expect(component.paymentErrorMessage()).toBe(message);

        await checkout.clickRetry();
        await fixture.whenStable();

        expect(component.selectedTier()?.id).toBe('regular');
        expect(await checkout.isTierVettedLocked('members')).toBe(true);
      });

      it('maps a TIER_VETTED_ONLY free-claim rejection to buyer copy', async () => {
        await loadGatedEvent([MEMBERS, OPEN]);
        component.openPaymentSidebar(false);
        await fixture.whenStable();
        expect(component.selectedTier()?.id).toBe('members');
        mockPaymentService.claimFreeTicket.mockRejectedValueOnce(
          new ConvexError({
            code: 'TIER_VETTED_ONLY',
            message: 'raw backend diagnostic',
            tierId: 'members',
          }),
        );

        await component.onFreeTicketClaimed();

        expect(component.paymentStatus()).toBe('error');
        expect(component.paymentErrorMessage()).toBe(
          'That rate is for vetted community members. Choose another rate.',
        );
      });

      it('only offers resale in tiers the buyer can buy', async () => {
        await loadGatedEvent([MEMBERS, OPEN], {
          lockedTierIds: ['members'],
          isSoldOut: true,
          remainingTickets: 0,
          resaleEnabled: true,
          resaleAvailable: 1,
          resaleTierIds: ['regular'],
        });
        const page = await pageHarness();

        expect(component.isResalePurchase()).toBe(true);
        expect(await page.getGetTicketsButtonText()).toBe('Get Resale Ticket');
        expect(await page.isVettedTiersGateVisible()).toBe(false);
        expect(component.selectedTier()?.id).toBe('regular');
      });
    });

    describe('open checkout for a tier that leaves the live event', () => {
      it('keeps the selected card until the checkout ends', async () => {
        await loadGatedEvent([OPEN, VIP, MEMBERS], {
          purchaseAccess: {allowed: true, source: 'direct'},
        });
        const checkout = await openCheckout();
        await checkout.selectTier('vip');
        await fixture.whenStable();
        await component.createCheckoutSession();
        await fixture.whenStable();

        // The organizer hides VIP (or the buyer loses access): the live
        // event stops carrying it while the buyer is paying.
        await pushGatedTiers([OPEN, MEMBERS]);

        expect(await checkout.getTierNames()).toEqual([
          'Regular',
          'VIP',
          'Members',
        ]);
        expect(await checkout.isTierSelected('vip')).toBe(true);
        expect(await checkout.getTierPriceText('vip')).toBe('$50.00');
        expect(component.totalAmount()).toBe(5000);
        expect(await (await pageHarness()).isNoTicketsOnSaleVisible()).toBe(
          false,
        );

        component.closePaymentSidebar();
        await fixture.whenStable();
        const reopened = await openCheckout();

        expect(await reopened.getTierNames()).toEqual(['Regular', 'Members']);
        expect(component.selectedTier()?.id).toBe('regular');
      });
    });

    describe('vetted member', () => {
      it('sees every tier, marks the vetted ones, and gets a ticket in one', async () => {
        await loadGatedEvent([OPEN, MEMBERS, VIP], {
          purchaseAccess: {allowed: true, source: 'direct'},
        });
        const checkout = await openCheckout();

        expect(await checkout.getTierNames()).toEqual([
          'Regular',
          'Members',
          'VIP',
        ]);
        expect(await checkout.isTierVettedGranted('regular')).toBe(false);
        expect(await checkout.isTierVettedGranted('members')).toBe(true);
        expect(await checkout.isTierVettedGranted('vip')).toBe(true);
        expect(await checkout.isLockedTiersNoteVisible()).toBe(false);

        await checkout.selectTier('members');
        await fixture.whenStable();
        await checkout.claimFreeTicket();
        await fixture.whenStable();

        expect(mockPaymentService.claimFreeTicket).toHaveBeenCalledWith(
          gatedEventId,
          1,
          'members',
        );
      });
    });

    // What the server reports to a viewer who can see no tier: sold out for
    // them (no stock in any tier they see), with no per-tier entries and no
    // resale they could buy.
    const NO_VISIBLE_TIER_AVAILABILITY: Partial<AvailabilityForEventDetails> = {
      isSoldOut: true,
      soldOutTierIds: [],
      tierRemaining: {},
      lockedTierIds: [],
      resaleEnabled: true,
      resaleAvailable: 0,
      resaleTierIds: [],
    };

    it('says no tickets are on sale, without hinting at hidden tiers, when no tier is visible', async () => {
      asSignedOut();
      await loadGatedEvent([], NO_VISIBLE_TIER_AVAILABILITY);
      const page = await pageHarness();

      expect(component.canBuyTickets()).toBe(false);
      expect(await page.isNoTicketsOnSaleVisible()).toBe(true);
      expect(await page.isGetTicketsButtonVisible()).toBe(false);
      expect(await page.isVettedTiersGateVisible()).toBe(false);
      expect(await page.isSoldOutBannerVisible()).toBe(false);
      expect(await page.isSalesEndedBannerVisible()).toBe(false);
      expect(await page.isResaleAvailableBannerVisible()).toBe(false);
      expect(await page.isResaleNotifyButtonVisible()).toBe(false);
    });

    it('says no tickets are on sale to a signed-in buyer, with no resale alerts', async () => {
      await loadGatedEvent([], NO_VISIBLE_TIER_AVAILABILITY);
      const page = await pageHarness();

      expect(await page.isNoTicketsOnSaleVisible()).toBe(true);
      expect(await page.isSoldOutBannerVisible()).toBe(false);
      expect(await page.isResaleNotifyButtonVisible()).toBe(false);
      expect(component.isResalePurchase()).toBe(false);
      expect(await page.isGetTicketsButtonVisible()).toBe(false);
    });

    it('offers no resale even if listings are reported while no tier is visible', async () => {
      await loadGatedEvent([], {
        ...NO_VISIBLE_TIER_AVAILABILITY,
        resaleAvailable: 2,
      });
      const page = await pageHarness();

      expect(await page.isNoTicketsOnSaleVisible()).toBe(true);
      expect(await page.isResaleAvailableBannerVisible()).toBe(false);
      expect(component.isResalePurchase()).toBe(false);
      expect(await page.isGetTicketsButtonVisible()).toBe(false);
    });

    it('moves to no tickets on sale when the organizer hides the last visible tier', async () => {
      await loadGatedEvent([OPEN]);
      expect(component.canBuyTickets()).toBe(true);

      await pushGatedTiers([]);
      await pushGatedAvailability(NO_VISIBLE_TIER_AVAILABILITY);

      const page = await pageHarness();
      expect(await page.isNoTicketsOnSaleVisible()).toBe(true);
      expect(await page.isSoldOutBannerVisible()).toBe(false);
      expect(await page.isResaleNotifyButtonVisible()).toBe(false);
    });

    // The confirmed dead end: the rate open to everyone is stopped or sold
    // out, a hidden rate still has stock, and the viewer cannot see it. Even
    // before the server reports the event sold out for this viewer, the page
    // must say so and never offer a checkout with nothing to pick.
    describe('every visible rate gone, a hidden one still on sale', () => {
      beforeEach(() => asSignedOut());

      it('says sales ended and offers no buy button when the visible rate is stopped', async () => {
        await loadGatedEvent([{...OPEN, salesStopped: true}], {
          resaleEnabled: true,
          resaleAvailable: 2,
        });
        const page = await pageHarness();

        expect(component.canBuyTickets()).toBe(false);
        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.isSalesEndedBannerVisible()).toBe(true);
        expect(await page.isSoldOutBannerVisible()).toBe(false);
        expect(await page.isVettedTiersGateVisible()).toBe(false);
        expect(await page.isNoTicketsOnSaleVisible()).toBe(false);
        // Resale opens only when the server says the whole event is sold
        // out, so the page's own finding offers neither resale nor alerts.
        expect(await page.isResaleAvailableBannerVisible()).toBe(false);
        expect(await page.isResaleNotifyButtonVisible()).toBe(false);
        expect(component.isResalePurchase()).toBe(false);
      });

      it('says sold out and offers no buy button when the visible rate is sold out', async () => {
        await loadGatedEvent([OPEN], {soldOutTierIds: ['regular']});
        const page = await pageHarness();

        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.isSoldOutBannerVisible()).toBe(true);
        expect(await page.isSalesEndedBannerVisible()).toBe(false);
      });

      it('does not open checkout from buy=true', async () => {
        fixture.componentRef.setInput('buy', 'true');
        await loadGatedEvent([{...OPEN, salesStopped: true}]);

        expect(component.isPaymentSidebarOpen()).toBe(false);
        component.openPaymentSidebar(false);
        expect(component.isPaymentSidebarOpen()).toBe(false);
      });

      it('reads the same once the server reports it sold out for this viewer', async () => {
        await loadGatedEvent([{...OPEN, salesStopped: true}], {
          isSoldOut: true,
          remainingTickets: 0,
          resaleEnabled: true,
          resaleAvailable: 0,
          resaleTierIds: [],
        });
        const page = await pageHarness();

        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.isSalesEndedBannerVisible()).toBe(true);
        expect(await page.isResaleAvailableBannerVisible()).toBe(false);
        expect(component.isResalePurchase()).toBe(false);
      });

      it('says sales ended for a signed-in buyer who is not vetted', async () => {
        await loadGatedEvent([{...OPEN, salesStopped: true}]);
        const page = await pageHarness();

        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.isSalesEndedBannerVisible()).toBe(true);
      });
    });

    it('gives the gate a full-size next step, as prominent as the contact button', async () => {
      asSignedOut();
      await loadGatedEvent([MEMBERS], {lockedTierIds: ['members']});
      const page = await pageHarness();

      expect(await page.isVettedTiersGateStepFullSizeButton()).toBe(true);
      expect(await page.isContactCommunityButtonVisible()).toBe(true);
    });

    // A publicly viewable event needs vetting to buy at the event level. The
    // server locks no tier there, so the page looks as it did before tier
    // visibility: tiers drawn normally and the event-level vetting notice.
    describe('publicly viewable event', () => {
      it('shows the event-level vetting notice and no tier locks to a signed-in buyer who is not vetted', async () => {
        await loadGatedEvent(
          [OPEN, {...MEMBERS, visibility: 'private'}],
          {purchaseAccess: {allowed: false}},
          'public_viewable',
        );
        const page = await pageHarness();

        expect(await page.isVettingNoticeVisible()).toBe(true);
        expect(await page.isVettedTiersGateVisible()).toBe(false);
        expect(await page.isNoTicketsOnSaleVisible()).toBe(false);
        expect(await page.isGetTicketsButtonVisible()).toBe(false);
        expect(await page.isSoldOutBannerVisible()).toBe(false);
      });

      it('marks no tier as vetted only for a vetted member', async () => {
        await loadGatedEvent(
          [OPEN, {...MEMBERS, visibility: 'private'}],
          {purchaseAccess: {allowed: true, source: 'direct'}},
          'public_viewable',
        );
        const checkout = await openCheckout();

        expect(await checkout.getTierNames()).toEqual(['Regular', 'Members']);
        expect(await checkout.isTierVettedGranted('members')).toBe(false);
        expect(await checkout.isTierVettedLocked('members')).toBe(false);
        expect(await checkout.isLockedTiersNoteVisible()).toBe(false);
      });
    });
  });
});
