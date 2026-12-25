import {
  Component,
  inject,
  signal,
  computed,
  linkedSignal,
  ChangeDetectionStrategy,
  type OnInit,
  effect,
  type Signal,
} from '@angular/core';
import {RouterLink} from '@angular/router';
import {FormField, form} from '@angular/forms/signals';
import {AuthService} from '@/core/services/auth.service';
import {
  CONVEX_AUTH_FAILED,
  injectConvexAuthReady,
} from '@/core/utils/convex-auth-ready';
import {injectQueries, injectQuery, skipToken} from 'convex-angular';
import {toast} from 'ngx-sonner';
import {
  ZardTabListDirective,
  ZardTabTriggerDirective,
} from '@ui/components/primitives/tabs/tabs.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {api} from '@convex/_generated/api';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {CheckInScannerComponent} from '@/features/admin/components/check-in-scanner/check-in-scanner.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {BraInputAffixComponent} from '@ui/components/primitives/input-affix/input-affix.component';
import {CheckInService} from '@/features/admin/services/check-in.service';
import {readInputValue} from '@ui/utils/dom-event';
import {EventDatePipe} from '@/utils/event-date.pipe';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';

import {type Id} from '@convex/_generated/dataModel';
import {getTicketTierListName} from '@shared/domain/ticket-tier';
import {type FunctionReturnType} from 'convex/server';
type Ticket = FunctionReturnType<typeof api.tickets.public.listByEvent>[0];
type Guest = FunctionReturnType<typeof api.events.guests.listByEvent>[0];
type ImportedEntry = FunctionReturnType<
  typeof api.events.imported_tickets.listByEvent
>[0];
type CheckInResult = FunctionReturnType<typeof api.events.check_in.checkIn>;

// Precompute lowercase search string to avoid repeated operations during filtering
type SearchableTicket = Ticket & {searchStr: string};
type SearchableGuest = Guest & {searchStr: string};
type SearchableImported = ImportedEntry & {searchStr: string};

/** Per-source door count for the imported check-in breakdown. */
interface ImportedSourceCount {
  sourceLabel: string;
  total: number;
  checkedIn: number;
}
interface ManualFeedback {
  kind: 'success' | 'error';
  message: string;
}

@Component({
  selector: 'app-check-in',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [CheckInService],
  imports: [
    ZardTabListDirective,
    ZardTabTriggerDirective,
    EventDatePipe,
    RouterLink,
    FormField,
    ZardButtonComponent,
    ZardCardComponent,
    ZardSkeletonComponent,
    CheckInScannerComponent,
    ZardInputDirective,
    BraInputAffixComponent,
  ],
  templateUrl: './check-in.component.html',
})
export class CheckInComponent implements OnInit {
  auth = inject(AuthService);
  checkInService = inject(CheckInService);
  private readonly alertDialog = inject(BraAlertDialogService);

  isProcessing = this.checkInService.isProcessing;
  lastResult = this.checkInService.lastResult;
  readonly isScannerExpanded = signal(false);
  readonly manualFeedback = signal<ManualFeedback | null>(null);
  private readonly recentTicketCheckIns = signal<Record<string, number>>({});
  private readonly recentTicketReverts = signal<Record<string, number | null>>(
    {},
  );
  private readonly recentGuestCheckIns = signal<Record<string, number>>({});
  private readonly recentImportedCheckIns = signal<Record<string, number>>({});
  readonly revertingTicketId = signal<string | null>(null);

  // Config
  private readonly convexAuthReady = injectConvexAuthReady();
  protected readonly authFailed = inject(CONVEX_AUTH_FAILED);
  protected readonly isAuthReconnecting = computed(
    () => !this.convexAuthReady(),
  );
  private readonly isRootAdmin = computed(
    () => this.auth.userRole() === 'root_admin',
  );

  protected retryAuth(): void {
    this.auth.retryConvexAuth();
  }

  private readonly eventsQueries = injectQueries(() => {
    if (!this.convexAuthReady()) {
      return {
        admin: skipToken,
        staff: skipToken,
      };
    }
    return {
      admin: this.isRootAdmin()
        ? {query: api.events.management.adminList, args: {}}
        : skipToken,
      staff: this.isRootAdmin()
        ? skipToken
        : {query: api.communities.scanners.myScannerEvents, args: {}},
    };
  });

  /**
   * Raw query data (undefined when the query is still loading). Used by the
   * reconciliation effect to distinguish "no events yet — wait" from
   * "events loaded and the selected one is gone — clear". Retains the last
   * confirmed event list for the same user across a transient auth drop so the
   * door header never flips to "Unknown Event" while reconnecting.
   */
  private readonly rawEventsData = linkedSignal<
    {
      userId: string | null;
      data:
        | FunctionReturnType<typeof api.events.management.adminList>
        | FunctionReturnType<typeof api.communities.scanners.myScannerEvents>
        | undefined;
    },
    | FunctionReturnType<typeof api.events.management.adminList>
    | FunctionReturnType<typeof api.communities.scanners.myScannerEvents>
    | undefined
  >({
    source: () => ({
      userId: this.auth.user()?._id ?? null,
      data: this.isRootAdmin()
        ? this.eventsQueries.results().admin
        : this.eventsQueries.results().staff,
    }),
    computation: (next, previous) => {
      if (next.data !== undefined) return next.data;
      if (
        previous &&
        next.userId !== null &&
        previous.source.userId === next.userId
      ) {
        return previous.value;
      }
      return undefined;
    },
  });

  readonly events = computed(() => this.rawEventsData() ?? []);

  readonly exitRoute = computed(() =>
    this.isRootAdmin() ? '/admin/communities' : '/',
  );
  readonly panelLabel = computed(() =>
    this.isRootAdmin() ? 'Scanner' : 'Door Staff',
  );

  // Signals
  readonly checkInModel = signal({eventId: '', filter: ''});
  f = form(this.checkInModel);

  readonly selectedEventId = computed(
    () => (this.checkInModel().eventId as Id<'events'>) || null,
  );

  private readonly rosterQueries = injectQueries(() => {
    const eventId = this.convexAuthReady() ? this.selectedEventId() : null;
    return {
      tickets: eventId
        ? {query: api.tickets.public.listByEvent, args: {eventId}}
        : skipToken,
      guests: eventId
        ? {query: api.events.guests.listByEvent, args: {eventId}}
        : skipToken,
    };
  });

  private readonly importedQuery = injectQuery(
    api.events.imported_tickets.listByEvent,
    () => {
      if (!this.convexAuthReady()) return skipToken;
      const eventId = this.selectedEventId();
      if (!eventId) return skipToken;
      return {eventId};
    },
  );

  /**
   * Stale-data guard for event switch A→B.
   *
   * convex-angular preserves the last successful `data()` across arg changes
   * for UX continuity (see QueryResult docs in `convex-angular/index.d.ts`
   * around `isLoading` / `data`). On a check-in screen that preservation is a
   * correctness risk: during the A→B switch the UI would render event-A's
   * roster against event-B's title, so a scanner could wave through a ticket
   * that is not valid for the displayed event.
   *
   * Policy: return `[]` whenever no event is selected or the query is still
   * loading. Rows populate only once the fresh event's data has arrived.
   * Any future policy change (e.g. show stale rows with a disabled state)
   * belongs in this helper — do NOT reintroduce imperative setters in effects.
   */
  private readonly rosterScopeKey = computed(() => {
    const userId = this.auth.user()?._id ?? null;
    const eventId = this.selectedEventId();
    return userId && eventId ? `${userId}:${eventId}` : null;
  });

  private retainRosterForEvent<T extends {_id: string}>(
    dataFn: () => readonly T[] | undefined,
    isLiveLoadingFn: () => boolean,
  ): Signal<T[] | undefined> {
    return linkedSignal<
      {
        scopeKey: string | null;
        eventId: Id<'events'> | null;
        data: readonly T[] | undefined;
        isLiveLoading: boolean;
      },
      T[] | undefined
    >({
      source: () => ({
        scopeKey: this.rosterScopeKey(),
        eventId: this.selectedEventId(),
        data: dataFn(),
        isLiveLoading: isLiveLoadingFn(),
      }),
      computation: (next, previous) => {
        if (!next.eventId) return undefined;
        // Live data for the active event takes precedence once settled.
        if (!next.isLiveLoading && next.data !== undefined) {
          return [...next.data];
        }
        // Keep the last confirmed roster for the exact same (user, event) across
        // a transient auth drop / resubscribe, but clear immediately on any
        // event or user switch (preserving the A->B stale-data guard).
        if (
          previous &&
          next.scopeKey !== null &&
          previous.source.scopeKey === next.scopeKey
        ) {
          return previous.value;
        }
        return undefined;
      },
    });
  }

  private readonly retainedTickets = this.retainRosterForEvent<Ticket>(
    () => this.rosterQueries.results().tickets,
    () => this.rosterQueries.statuses().tickets === 'pending',
  );
  private readonly retainedGuests = this.retainRosterForEvent<Guest>(
    () => this.rosterQueries.results().guests,
    () => this.rosterQueries.statuses().guests === 'pending',
  );
  private readonly retainedImported = this.retainRosterForEvent<ImportedEntry>(
    () => this.importedQuery.data(),
    () => this.importedQuery.isLoading(),
  );

  // Roster + loading state derive directly from the query signals — single
  // source of truth, no effect/setter mirror.
  readonly tickets = computed<Ticket[]>(() => this.retainedTickets() ?? []);
  readonly guests = computed<Guest[]>(() => this.retainedGuests() ?? []);
  readonly importedEntries = computed<ImportedEntry[]>(
    () => this.retainedImported() ?? [],
  );

  // injectQueries exposes per-key state only through the aggregate `statuses()`
  // record — there is no per-key `isLoading` signal to re-export. Derive each
  // roster's loading flag from its OWN key's status, never the aggregate
  // `isLoading()` (which spans both keys and would gate one roster on the
  // other's fetch). Treat not-ready/skipped as loading only when no retained
  // roster exists for the active event so door staff never see a false empty
  // state or lose a loaded list during a transient reconnect.
  readonly isLoadingTickets = computed(() => {
    if (!this.selectedEventId()) return false;
    if (this.retainedTickets() !== undefined) return false;
    if (!this.convexAuthReady()) return true;
    const status = this.rosterQueries.statuses().tickets;
    return status === 'pending' || status === 'skipped';
  });
  readonly isLoadingGuests = computed(() => {
    if (!this.selectedEventId()) return false;
    if (this.retainedGuests() !== undefined) return false;
    if (!this.convexAuthReady()) return true;
    const status = this.rosterQueries.statuses().guests;
    return status === 'pending' || status === 'skipped';
  });

  readonly activeTab = signal<'tickets' | 'guests'>('tickets');

  /** Tiers of the selected event; ticket rows only carry the tier id. */
  private readonly selectedEventTiers = computed(
    () =>
      this.events().find((e) => e._id === this.selectedEventId())
        ?.ticketTiers ?? [],
  );

  /** Display name for a ticket's tier, resolved from the selected event. */
  ticketTierName(ticket: Ticket): string {
    return getTicketTierListName(this.selectedEventTiers(), ticket.tier);
  }

  // Precomputed searchable lists
  readonly searchableTickets = computed<SearchableTicket[]>(() => {
    const tiers = this.selectedEventTiers();
    return this.tickets().map((t) => ({
      ...t,
      searchStr:
        `${t._id} ${t.user?.name || ''} ${t.user?.email || ''} ${t.guestEmail || ''} ${getTicketTierListName(tiers, t.tier)}`.toLowerCase(),
    }));
  });

  readonly searchableGuests = computed<SearchableGuest[]>(() => {
    return this.guests().map((g) => ({
      ...g,
      searchStr: `${g.name} ${g.email || ''} ${g.type}`.toLowerCase(),
    }));
  });

  // Computed filtered lists
  readonly filteredTickets = computed(() => {
    const all = this.searchableTickets();
    const term = this.checkInModel().filter?.toLowerCase() || '';
    if (!term) return all;

    return all.filter((t) => t.searchStr.includes(term));
  });

  readonly filteredGuests = computed(() => {
    const all = this.searchableGuests();
    const term = this.checkInModel().filter?.toLowerCase() || '';
    if (!term) return all;

    return all.filter((g) => g.searchStr.includes(term));
  });

  // Imported (external) entries also match on their external reference (barcode
  // digits) so door staff can type the number printed under the QR when a scan
  // fails — the manual fallback for external tickets.
  readonly searchableImported = computed<SearchableImported[]>(() => {
    return this.importedEntries().map((entry) => ({
      ...entry,
      searchStr:
        `${entry.name} ${entry.email || ''} ${entry.externalRef || ''} ${entry.orderRef || ''} ${entry.ticketTypeLabel || ''} ${entry.sourceLabel}`.toLowerCase(),
    }));
  });

  readonly filteredImported = computed(() => {
    const all = this.searchableImported();
    const term = this.checkInModel().filter?.toLowerCase() || '';
    if (!term) return all;

    return all.filter((entry) => entry.searchStr.includes(term));
  });

  readonly isLoadingImported: Signal<boolean> = this.importedQuery.isLoading;

  /**
   * Per-source door counts for imported entries (total + checked-in), so the
   * combined door total presents the breakdown rather than silently folding
   * external attendees into the ticket-scoped counter. Derived here from the
   * table, mirroring how guest check-in counts are derived today.
   */
  readonly importedSourceCounts = computed<ImportedSourceCount[]>(() => {
    const bySource = new Map<string, ImportedSourceCount>();
    for (const entry of this.importedEntries()) {
      const existing = bySource.get(entry.sourceLabel) ?? {
        sourceLabel: entry.sourceLabel,
        total: 0,
        checkedIn: 0,
      };
      existing.total += 1;
      if (this.importedCheckedInAt(entry) !== undefined)
        existing.checkedIn += 1;
      bySource.set(entry.sourceLabel, existing);
    }
    return [...bySource.values()].sort((a, b) =>
      a.sourceLabel.localeCompare(b.sourceLabel),
    );
  });

  readonly eventTitle = computed(() => {
    const id = this.selectedEventId();
    if (!id) return null;
    const ev = this.events().find(
      (e: {_id: Id<'events'>; title: string}) => e._id === id,
    );
    return ev?.title || 'Unknown Event';
  });

  constructor() {
    // Clear previous results when event changes
    effect(() => {
      this.selectedEventId();
      this.checkInService.lastResult.set(null);
      this.manualFeedback.set(null);
      this.recentTicketCheckIns.set({});
      this.recentTicketReverts.set({});
      this.recentGuestCheckIns.set({});
      this.recentImportedCheckIns.set({});
      this.revertingTicketId.set(null);
    });

    // Clear stale dropdown selection when the selected event disappears from
    // the events list (e.g., an organizer cancels or unpublishes an event while
    // a scanner has it selected). Without this, the scanner ends up with an
    // empty ticket/guest list and no indication why.
    //
    // Guarded against the initial loading state: only reconcile when the events
    // query has actually returned data (rawEventsData !== undefined). Treating a
    // loading query as "empty" would clobber legitimate selections on first render.
    effect(() => {
      const data = this.rawEventsData();
      if (data === undefined) return;
      const selectedId = this.selectedEventId();
      this.reconcileSelectedEventSelection(data, selectedId);
    });
  }

  ngOnInit() {
    this.checkInService.initAudio();
  }

  /**
   * Clear the dropdown selection if the currently selected event is no longer
   * present in the events list (cancelled, unpublished, or access revoked).
   * Shows a warning toast so the scanner understands why the list emptied.
   *
   * Exposed as a method so it can be unit-tested without mocking the Convex
   * subscription pipeline.
   */
  reconcileSelectedEventSelection(
    currentEvents: readonly {_id: string}[],
    selectedId: Id<'events'> | null,
  ): void {
    if (!selectedId) return;
    const stillPresent = currentEvents.some((e) => e._id === selectedId);
    if (stillPresent) return;
    this.checkInModel.update((m) => ({...m, eventId: ''}));
    toast.warning('Event is no longer available');
  }

  /** Called by the scanner child when a QR code is detected. */
  onQRScanned(data: string): void {
    this.checkInService.triggerHaptic();
    // Forward the scanned event so the external-ticket fallback can resolve
    // RA-style barcodes against this event's imported entries.
    void this.checkInService.checkIn(data, this.selectedEventId() ?? undefined);
  }

  /** Check in a ticket from the manual list. */
  async checkInTicket(scanData: string): Promise<void> {
    await this.checkInService.checkIn(
      scanData,
      this.selectedEventId() ?? undefined,
    );
    this.applyManualCheckInResult('ticket', scanData, this.lastResult());
  }

  /** Ask for confirmation before undoing a native ticket check-in. */
  confirmTicketCheckInRevert(ticket: Ticket): void {
    if (
      this.isProcessing() ||
      this.revertingTicketId() ||
      !this.isTicketCheckedIn(ticket)
    ) {
      return;
    }

    const attendee = this.ticketAttendeeName(ticket);
    this.alertDialog.confirm({
      zTitle: 'Undo check-in?',
      zDescription: `Mark ${attendee}'s ticket as not checked in? They can be checked in again.`,
      zOkText: 'Undo check-in',
      zCancelText: 'Keep checked in',
      zMaskClosable: false,
      zOnOk: () => {
        void this.revertTicketCheckIn(ticket);
      },
    });
  }

  /** Check in a guest from the guest list. */
  async checkInGuest(guestId: string): Promise<void> {
    await this.checkInService.checkInGuest(guestId);
    this.applyManualCheckInResult('guest', guestId, this.lastResult());
  }

  /** Check in an external (imported) ticket holder from the imported list. */
  async checkInImported(entryId: string): Promise<void> {
    const result = await this.checkInService.checkInImported(entryId);
    if (!result) {
      this.manualFeedback.set({
        kind: 'error',
        message: 'External ticket check-in did not start.',
      });
      return;
    }
    if (!result.success) {
      this.manualFeedback.set({kind: 'error', message: result.message});
      return;
    }
    const timestamp = result.entry.checkedInAt ?? Date.now();
    this.recentImportedCheckIns.update((current) => ({
      ...current,
      [entryId]: timestamp,
    }));
    // A re-check of an already-admitted holder signals a duplicate, matching the
    // native ticket path's failure feedback — not a fresh green success.
    this.manualFeedback.set(
      result.alreadyCheckedIn
        ? {kind: 'error', message: 'Already checked in.'}
        : {kind: 'success', message: 'External ticket holder checked in.'},
    );
  }

  enableScannerSounds(): void {
    void this.checkInService.enableSoundFromGesture();
  }

  onEventSelectionChange(event: Event): void {
    const eventId = readInputValue(event.target);
    if (eventId === null) return;
    this.checkInModel.update((m) => ({...m, eventId}));
  }

  ticketCheckInLabel(ticket: Ticket, rowIndex: number): string {
    const attendee = this.ticketAttendeeName(ticket);
    const tier = this.ticketTierName(ticket);
    const status = this.ticketDisplayStatus(ticket) || 'unknown status';
    return `Check in ticket row ${rowIndex + 1}, ${tier} ticket, status ${status}, id ${this.idSuffix(ticket._id)}, for ${attendee}`;
  }

  ticketRevertLabel(ticket: Ticket, rowIndex: number): string {
    return `Undo check-in for ticket row ${rowIndex + 1}, id ${this.idSuffix(ticket._id)}, for ${this.ticketAttendeeName(ticket)}`;
  }

  guestCheckInLabel(guest: Guest, rowIndex: number): string {
    const type = guest.type || 'guest';
    const name = guest.name || 'guest';
    return `Check in guest row ${rowIndex + 1}, ${type}, id ${this.idSuffix(guest._id)}, for ${name}`;
  }

  isTicketRecentlyCheckedIn(ticketId: string): boolean {
    return this.recentTicketCheckIns()[ticketId] !== undefined;
  }

  isTicketCheckedIn(ticket: Ticket): boolean {
    return (
      this.ticketDisplayStatus(ticket) === 'used' ||
      this.isTicketRecentlyCheckedIn(ticket._id)
    );
  }

  ticketDisplayStatus(ticket: Ticket): Ticket['status'] {
    return this.isTicketLocallyReverted(ticket) ? 'valid' : ticket.status;
  }

  ticketCheckedInAt(ticket: Ticket): number | undefined {
    if (this.isTicketLocallyReverted(ticket)) return undefined;
    return ticket.checkedInAt ?? this.recentTicketCheckIns()[ticket._id];
  }

  guestCheckedInAt(guest: Guest): number | undefined {
    return guest.checkedInAt ?? this.recentGuestCheckIns()[guest._id];
  }

  importedCheckedInAt(entry: ImportedEntry): number | undefined {
    return entry.checkedInAt ?? this.recentImportedCheckIns()[entry._id];
  }

  importedCheckInLabel(entry: ImportedEntry, rowIndex: number): string {
    const name = entry.name || 'external ticket holder';
    return `Check in external row ${rowIndex + 1}, source ${entry.sourceLabel}, id ${this.idSuffix(entry._id)}, for ${name}`;
  }

  private applyManualCheckInResult(
    type: 'ticket' | 'guest',
    id: string,
    result: CheckInResult | null,
  ): void {
    if (!result) {
      this.manualFeedback.set({
        kind: 'error',
        message: `${type === 'ticket' ? 'Ticket' : 'Guest'} check-in did not start.`,
      });
      return;
    }

    if (!result.success) {
      this.manualFeedback.set({kind: 'error', message: result.message});
      return;
    }

    const checkedInAt =
      type === 'ticket'
        ? result.ticket?.checkedInAt
        : result.guest?.checkedInAt;
    const timestamp = checkedInAt ?? Date.now();

    if (type === 'ticket') {
      this.recentTicketReverts.update((current) => {
        const next = {...current};
        delete next[id];
        return next;
      });
      this.recentTicketCheckIns.update((current) => ({
        ...current,
        [id]: timestamp,
      }));
    } else {
      this.recentGuestCheckIns.update((current) => ({
        ...current,
        [id]: timestamp,
      }));
    }

    this.manualFeedback.set({
      kind: 'success',
      message:
        type === 'ticket'
          ? 'Ticket checked in. Row marked verified.'
          : 'Guest checked in. Row marked checked in.',
    });
  }

  private async revertTicketCheckIn(ticket: Ticket): Promise<void> {
    if (this.isProcessing() || this.revertingTicketId()) {
      this.manualFeedback.set({
        kind: 'error',
        message: 'Wait for the current door action to finish, then try again.',
      });
      return;
    }

    const ticketId = ticket._id;
    const revertedCheckedInAt = this.ticketCheckedInAt(ticket) ?? null;
    this.revertingTicketId.set(ticketId);
    this.manualFeedback.set(null);

    try {
      const result = await this.checkInService.revertCheckIn(ticketId);
      if (!result) {
        this.manualFeedback.set({
          kind: 'error',
          message: 'Check-in undo did not start.',
        });
        return;
      }
      if (!result.success) {
        this.manualFeedback.set({kind: 'error', message: result.message});
        return;
      }

      this.recentTicketCheckIns.update((current) => {
        const next = {...current};
        delete next[ticketId];
        return next;
      });
      this.recentTicketReverts.update((current) => ({
        ...current,
        [ticketId]: revertedCheckedInAt,
      }));
      this.manualFeedback.set({
        kind: 'success',
        message: 'Check-in undone. Ticket is valid again.',
      });
    } finally {
      this.revertingTicketId.set(null);
    }
  }

  private isTicketLocallyReverted(ticket: Ticket): boolean {
    const recentReverts = this.recentTicketReverts();
    if (!Object.hasOwn(recentReverts, ticket._id)) return false;

    const revertedCheckedInAt = recentReverts[ticket._id];
    return (
      ticket.status === 'used' &&
      (ticket.checkedInAt ?? null) === revertedCheckedInAt
    );
  }

  private ticketAttendeeName(ticket: Ticket): string {
    return (
      ticket.user?.name || ticket.user?.email || ticket.guestEmail || 'attendee'
    );
  }

  private idSuffix(id: string): string {
    return (id.length <= 8 ? id : id.slice(-6)).toUpperCase();
  }
}
