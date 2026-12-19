import {
  Component,
  inject,
  signal,
  computed,
  effect,
  linkedSignal,
  resource,
  ChangeDetectionStrategy,
  input,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  Injector,
  type TemplateRef,
  afterNextRender,
  viewChild,
  viewChildren,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {form, FormField, type MaybeFieldTree} from '@angular/forms/signals';
import {ConvexError} from 'convex/values';
import {type HasUnsavedChanges} from '../../guards/unsaved-changes.guard';
import {AuthService} from '@/core/services/auth.service';
import {CommunitiesService} from '@/core/services/communities.service';
import {EventsService} from '@/features/admin/services/events.service';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {BraDatePickerComponent} from '@ui/components/composites/date-picker/date-picker.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {EventPosterUploaderComponent} from '@/features/admin/components/event-poster-uploader/event-poster-uploader.component';
import {
  EventPublishDialogComponent,
  type PublishedEvent,
} from '@/features/admin/components/event-publish-dialog/event-publish-dialog.component';
import {
  ZardAccordionComponent,
  ZardAccordionContentDirective,
  ZardAccordionItemComponent,
} from '@ui/components/composites/accordion/accordion.component';
import {BraRuleHeadingComponent} from '@ui/components/primitives/rule-heading/rule-heading.component';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {type BraDialogRef} from '@ui/components/composites/dialog/dialog-ref';
import {
  formatDateYmd,
  isDateDirty,
  combineLocalEventDateTime,
} from '@/features/admin/utils/event-date.utils';
import {type Id} from '@convex/_generated/dataModel';
import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import {MAX_EVENT_TITLE_LENGTH} from '@shared/constants';
import {extractConvexErrorMessage} from '@/core/utils/error-message.utils';
import {isRecord} from '@shared/type-guards';
import {TICKET_TIER_IN_USE_REASON} from '@shared/domain/ticket-tier';
import {toast} from 'ngx-sonner';
import {logger} from '@/utils/logger';
import {safeResourceValue} from '@/utils/resource';
import {
  isSignalFormFieldInvalid,
  signalFormFieldHasError,
  signalFormFieldErrorMessage,
} from '@/utils/signal-form';
import {eventFormSchema} from './event-editor.form-schema';
import {
  type EditorSectionFlags,
  type EditorSectionId,
  accessSummary,
  descriptionSummary,
  detailsSummary,
  firstFlaggedSection,
  ticketsSummary,
  needsEndDateField,
  whenHelpText,
  withImpliedEndDate,
} from './event-editor.sections';
import {EventBuyerPreviewComponent} from './buyer-preview/event-buyer-preview.component';
import {
  type EventFormModel,
  type LoadedEventState,
  type EventEditorSourceState,
  type TicketTierDraft,
  startOfToday,
  parseOptionalWholeNumber,
  buildEventFormModel,
  createTicketTierDrafts,
  resolveFormModelFromSource,
  resolveTicketTierDraftsFromSource,
  resolveTicketTierDrafts,
  ticketTierDraftsEqual,
  toPreviewTicketTiers,
  humanizeSaveError,
} from './event-editor.form-model';
import {EventTicketTiersEditorComponent} from './ticket-tiers-editor/ticket-tiers-editor.component';
import {TicketTierVisibilityWarningsComponent} from './ticket-tiers-editor/ticket-tier-visibility-warnings.component';

/** Who the buyer view stands in for, as the preview names it. */
type PreviewAudience = ReturnType<EventBuyerPreviewComponent['audience']>;

interface ResolvedCreateCommunityScope {
  id: Id<'organizers'>;
  name: string;
}

@Component({
  selector: 'app-event-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    FormField,
    ZardButtonComponent,
    ZardCardComponent,
    BraDatePickerComponent,
    ZardSkeletonComponent,
    EventPosterUploaderComponent,
    EventPublishDialogComponent,
    EventTicketTiersEditorComponent,
    TicketTierVisibilityWarningsComponent,
    EventBuyerPreviewComponent,
    ZardAccordionComponent,
    ZardAccordionItemComponent,
    ZardAccordionContentDirective,
    BraRuleHeadingComponent,
  ],
  templateUrl: './event-editor.component.html',
  host: {
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  styles: [
    `
      :host {
        display: block;
        min-height: 100vh;
        background: hsl(var(--background));
      }
    `,
  ],
})
export class EventEditorComponent implements HasUnsavedChanges {
  /** Template-accessible enum for visibility comparisons */
  protected readonly EVENT_VISIBILITY = EVENT_VISIBILITY;

  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private auth = inject(AuthService);
  private communitiesService = inject(CommunitiesService);
  private eventsService = inject(EventsService);
  private destroyRef = inject(DestroyRef);
  private readonly dialog = inject(BraDialogService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Tracks the current upload's AbortController for cancellation on file change or destroy */
  private readonly uploadAbortController = signal<AbortController | null>(null);

  /** Events list route — always community admin since admin dashboard no longer has an events tab */
  readonly eventsListRoute = '/community-admin/events';

  /** Event management route prefix — always community admin since admin dashboard no longer has an events tab */
  readonly eventManagementRoutePrefix = '/community-admin';
  readonly eventsListQueryParams = computed(() => {
    const community = this.route.snapshot.queryParamMap.get('community');
    return community ? {community} : null;
  });

  /**
   * Community context — provided at the community-admin shell level.
   * Optional inject so the editor also works under /admin routes (fallback to event's own organizerId).
   */
  private communityContext = inject(CommunityContextService, {optional: true});

  readonly id = input<string>();

  // Consistent styling for manually controlled inputs (replacing ZardInputDirective)
  readonly inputClasses =
    'font-sans border rounded-sm px-3 py-2 bg-background border-border text-foreground w-full focus:outline-none focus:ring-2 focus:ring-primary/50 transition-colors placeholder:text-muted-foreground/40 disabled:opacity-50 disabled:cursor-not-allowed';
  readonly errorClasses =
    'border-destructive/50 text-destructive-text focus:ring-destructive/50';
  /**
   * Date picker trigger styled to match `inputClasses`. The extra classes
   * undo the button defaults (fixed height, medium weight, hover tint, and
   * the dark-mode `input/30` fill) the trigger inherits from z-button. `pr-4` puts the calendar icon at the same
   * inset as the native time input's clock in Chromium. z-button paints a
   * full-strength red border on aria-invalid; match the /50 that
   * `errorClasses` gives the native inputs.
   */
  readonly dateTriggerClasses = `${this.inputClasses} h-auto pr-4 text-base font-normal hover:bg-background dark:bg-background dark:hover:bg-background aria-invalid:border-destructive/50`;

  readonly isCreateMode = computed(() => !this.id());

  private async loadEditableEvent(id: string): Promise<LoadedEventState> {
    const event = await this.eventsService.getOneForEdit(id);
    return {
      event,
      currentPosterUrl: event.poster
        ? this.eventsService.getPosterUrl(event, event.poster, {
            thumb: '400x400',
          })
        : null,
      eventModel: buildEventFormModel(event),
      ticketTiers: createTicketTierDrafts(event.ticketTiers),
    };
  }

  private readonly editEventResource = resource({
    params: () => {
      const id = this.id();
      return id ? {id} : undefined;
    },
    loader: async ({params}): Promise<LoadedEventState> => {
      try {
        return await this.loadEditableEvent(params.id);
      } catch (error) {
        logger.error('Error loading event', error);
        throw error;
      }
    },
  });

  private readonly createCommunityScopeParam = computed(() => {
    if (!this.isCreateMode()) return undefined;
    return this.route.snapshot.queryParamMap.get('community') ?? undefined;
  });

  private readonly createCommunityScopeResource = resource({
    params: () => {
      const community = this.createCommunityScopeParam();
      return community ? {community} : undefined;
    },
    loader: async ({params}): Promise<ResolvedCreateCommunityScope> => {
      const community = await this.communitiesService.getAdminBySlugOrId(
        params.community,
      );
      if (!community) {
        throw new Error(`Community not found: ${params.community}`);
      }

      return {id: community._id, name: community.name};
    },
  });

  private readonly resolvedCreateCommunityScope = computed(
    () => safeResourceValue(this.createCommunityScopeResource) ?? null,
  );

  private readonly createCommunityScopeSync = effect(() => {
    const scope = this.resolvedCreateCommunityScope();
    if (!scope || !this.isCreateMode()) return;

    this.communityContext?.selectCommunity(scope.id);
    this.communityContext?.setResolvedNames(new Map([[scope.id, scope.name]]));
  });

  private readonly isCreateOrganizerRevoked = computed(() => {
    if (!this.isCreateMode()) return false;
    const boundOrganizerId = this.eventModel().organizerId;
    if (!boundOrganizerId) return false;
    if (!this.communityContext?.isLoaded()) return false;
    return !this.communityContext
      .communities()
      .includes(boundOrganizerId as Id<'organizers'>);
  });

  readonly createCommunityScopeMessage = computed(() => {
    if (this.isCreateOrganizerRevoked()) {
      return 'Your access to this community is no longer available. Go back to events and pick a valid community before saving.';
    }

    const community = this.createCommunityScopeParam();
    if (!community) return null;

    if (this.createCommunityScopeResource.error()) {
      return `Could not resolve community "${community}". Go back to events and pick a valid community.`;
    }

    if (!this.resolvedCreateCommunityScope()) {
      return 'Resolving community scope...';
    }

    return null;
  });

  /** The `?community=` scope is still being looked up. */
  private readonly isCommunityScopeResolving = computed(
    () =>
      this.createCommunityScopeParam() !== undefined &&
      !this.createCommunityScopeResource.error() &&
      this.resolvedCreateCommunityScope() === null,
  );

  readonly isCreateCommunityScopeBlocking = computed(() => {
    if (this.isCreateOrganizerRevoked()) {
      return true;
    }

    return (
      this.createCommunityScopeParam() !== undefined &&
      this.resolvedCreateCommunityScope() === null
    );
  });

  private readonly createOrganizerId = computed(() => {
    if (!this.isCreateMode()) return '';

    const community = this.createCommunityScopeParam();
    if (community) {
      return this.resolvedCreateCommunityScope()?.id ?? '';
    }

    return this.communityContext?.selectedCommunityId() ?? '';
  });

  private readonly editorSourceState = computed<EventEditorSourceState>(() => ({
    id: this.id(),
    loadedState: safeResourceValue(this.editEventResource),
    createOrganizerId: this.createOrganizerId(),
  }));

  // Signal-based form model (using strings for number inputs for HTML compatibility)
  readonly eventModel = linkedSignal<EventEditorSourceState, EventFormModel>({
    source: this.editorSourceState,
    computation: (source, previous) =>
      resolveFormModelFromSource(source, previous),
  });

  /**
   * Ticket tiers, kept outside the Signal Form because `form()` cannot follow
   * removals from an array (see TicketTierDraft).
   */
  readonly ticketTiers = linkedSignal<
    EventEditorSourceState,
    TicketTierDraft[]
  >({
    source: this.editorSourceState,
    computation: (source, previous) =>
      resolveTicketTierDraftsFromSource(source, previous),
  });

  /** Tiers as loaded (or the create defaults), for dirty tracking. */
  private readonly pristineTicketTiers = linkedSignal<
    EventEditorSourceState,
    TicketTierDraft[]
  >({
    source: this.editorSourceState,
    computation: (source, previous) =>
      resolveTicketTierDraftsFromSource(source, previous),
  });

  readonly ticketTiersChanged = computed(
    () =>
      !ticketTierDraftsEqual(this.ticketTiers(), this.pristineTicketTiers()),
  );

  private readonly resolvedTicketTiers = computed(() =>
    resolveTicketTierDrafts(this.ticketTiers()),
  );

  /** First tier problem; blocks save, and a blocked save opens its tier. */
  readonly ticketTierError = computed(() => {
    const resolved = this.resolvedTicketTiers();
    return resolved.valid ? null : resolved.error;
  });

  /** Every tier's first problem, so the tier list marks each row. */
  readonly ticketTierErrors = computed(() => {
    const resolved = this.resolvedTicketTiers();
    return resolved.valid ? [] : resolved.errors;
  });

  readonly eventForm = form(
    this.eventModel,
    eventFormSchema({
      minimumEventDate: () => this.minimumEventDate(),
      isCreateMode: () => this.isCreateMode(),
      pristineDate: () => this.pristineModel().date,
    }),
  );

  readonly isLoading = computed(
    () => this.editEventResource.status() === 'loading',
  );
  readonly isSubmitting = signal(false);
  readonly error = computed(() =>
    this.editEventResource.error() ? 'Failed to load event data' : null,
  );
  readonly submitError = signal<string | null>(null);
  readonly submitted = signal(false);

  /** Snapshot of the model at load time — used to detect user edits */
  private readonly pristineModel = linkedSignal<
    EventEditorSourceState,
    EventFormModel
  >({
    source: this.editorSourceState,
    computation: (source, previous) =>
      resolveFormModelFromSource(source, previous),
  });

  /** Bypasses the dirty guard after a successful save (navigation is intentional) */
  private readonly justSaved = signal(false);

  /** Whether the form has unsaved user edits — used by the canDeactivate guard */
  readonly isDirty = computed(() => {
    if (this.justSaved()) return false;
    const current = this.eventModel();
    const pristine = this.pristineModel();
    return (
      current.title !== pristine.title ||
      current.location !== pristine.location ||
      current.description !== pristine.description ||
      current.time !== pristine.time ||
      current.totalTickets !== pristine.totalTickets ||
      this.ticketTiersChanged() ||
      current.maxTicketsPerUser !== pristine.maxTicketsPerUser ||
      current.organizerId !== pristine.organizerId ||
      current.visibility !== pristine.visibility ||
      this.hasPosterChange() ||
      isDateDirty(current.date, pristine.date) ||
      current.endTime !== pristine.endTime ||
      isDateDirty(current.endDate, pristine.endDate)
    );
  });

  readonly event = computed(
    () => safeResourceValue(this.editEventResource)?.event ?? null,
  );
  readonly currentPosterUrl = computed(
    () => safeResourceValue(this.editEventResource)?.currentPosterUrl ?? null,
  );
  readonly uploadProgress = signal<number | null>(null);

  // ── Publish dialog state ────────────────────────────────────────────
  readonly showPublishDialog = signal(false);

  // ── Poster state ────────────────────────────────────────────────────
  readonly posterFile = signal<File | null>(null);
  readonly hasPosterChange = signal(false);

  /** Display name of the auto-scoped community, or null if unavailable */
  readonly communityName = computed(() => {
    if (this.isCreateOrganizerRevoked()) {
      return null;
    }

    const community = this.createCommunityScopeParam();
    if (community) {
      return this.resolvedCreateCommunityScope()?.name ?? null;
    }

    return this.communityContext?.selectedCommunityName() ?? null;
  });

  readonly maxEventTitleLength = MAX_EVENT_TITLE_LENGTH;
  readonly eventTitleWarningLength = Math.floor(MAX_EVENT_TITLE_LENGTH * 0.9);

  readonly minimumEventDate = computed(() => startOfToday());

  // Form validity computed
  readonly isFormValid = computed(() => {
    return (
      !this.isCreateCommunityScopeBlocking() &&
      !this.eventForm().invalid() &&
      this.ticketTierError() === null
    );
  });

  /**
   * Save buttons are unavailable only while a save runs or the community scope
   * is still resolving. An invalid form keeps them enabled so pressing one
   * shows what is wrong and opens it.
   */
  readonly saveUnavailable = computed(
    () => this.isSubmitting() || this.isCommunityScopeResolving(),
  );

  isFieldInvalid<T>(field: MaybeFieldTree<T>): boolean {
    return isSignalFormFieldInvalid(field, this.submitted());
  }

  /**
   * Like isFieldInvalid, but also reports invalid as soon as the user edits
   * the field, so clearing a loaded title shows the error before blur.
   * A pristine empty create form stays quiet.
   */
  isFieldInvalidOrDirty<T>(field: MaybeFieldTree<T>): boolean {
    return isSignalFormFieldInvalid(field, this.submitted(), {
      includeDirty: true,
    });
  }

  hasError<T>(field: MaybeFieldTree<T>, errorKind: string): boolean {
    return signalFormFieldHasError(field, errorKind);
  }

  /** First end-window validation message, or null when the end fields are valid. */
  protected endWindowError(): string | null {
    return signalFormFieldErrorMessage(this.eventForm.endTime, [
      'endDateTimePair',
      'invalidEventTime',
      'endBeforeStart',
      'endTooFar',
    ]);
  }

  // ── Visible field errors (one rule each, shared by template and headers) ──
  // A pristine empty create form stays quiet until the title is edited,
  // touched, or a save is attempted.
  readonly titleErrorShown = computed(
    () =>
      this.isFieldInvalidOrDirty(this.eventForm.title) ||
      this.hasError(this.eventForm.title, 'maxLength') ||
      (this.hasError(this.eventForm.title, 'required') &&
        this.eventModel().title.length > 0),
  );
  readonly dateErrorShown = computed(
    () =>
      this.isFieldInvalid(this.eventForm.date) ||
      this.hasError(this.eventForm.date, 'pastDate'),
  );
  readonly timeErrorShown = computed(
    () =>
      this.isFieldInvalid(this.eventForm.time) ||
      this.hasError(this.eventForm.time, 'invalidEventTime'),
  );
  readonly totalTicketsErrorShown = computed(
    () =>
      this.isFieldInvalid(this.eventForm.totalTickets) ||
      this.hasError(this.eventForm.totalTickets, 'minTickets') ||
      this.hasError(this.eventForm.totalTickets, 'wholeNumber'),
  );
  readonly maxTicketsErrorShown = computed(
    () =>
      this.hasError(this.eventForm.maxTicketsPerUser, 'wholeNumber') ||
      this.hasError(this.eventForm.maxTicketsPerUser, 'minValue'),
  );
  private readonly communityScopeFailed = computed(
    () =>
      this.isCreateOrganizerRevoked() ||
      (this.createCommunityScopeParam() !== undefined &&
        !!this.createCommunityScopeResource.error()),
  );

  // ── Sections ────────────────────────────────────────────────────────
  /** Open section. Both modes arrive on details: it holds what identifies the event. */
  readonly openSection = signal<string | null>('details');

  /** Sections holding a field that currently shows an error. */
  readonly sectionProblems = computed<EditorSectionFlags>(() => ({
    details:
      this.titleErrorShown() ||
      this.dateErrorShown() ||
      this.timeErrorShown() ||
      this.endWindowError() !== null,
    tickets:
      this.totalTicketsErrorShown() ||
      this.maxTicketsErrorShown() ||
      this.ticketTierError() !== null,
    access:
      this.communityScopeFailed() ||
      (this.submitted() && this.eventForm.organizerId().invalid()),
    description: false,
  }));

  readonly sectionSummaries = computed<Record<EditorSectionId, string>>(() => {
    const model = this.eventModel();
    return {
      details: detailsSummary(model),
      tickets: ticketsSummary(this.ticketTiers(), model),
      access: accessSummary(model.visibility),
      description: descriptionSummary(model.description),
    };
  });

  private readonly sectionHosts = viewChildren<
    ZardAccordionItemComponent,
    ElementRef<HTMLElement>
  >(ZardAccordionItemComponent, {read: ElementRef});

  /**
   * Opens the first section with a problem and focuses its first invalid
   * field (or its header). A tier problem also opens that tier's row.
   */
  private revealFirstProblem(): void {
    const section = firstFlaggedSection(this.sectionProblems());
    if (!section) return;
    this.openSection.set(section);
    const tierKey = section === 'tickets' ? this.invalidTierKey() : null;
    if (tierKey !== null) this.openTierKey.set(tierKey);
    afterNextRender(() => this.focusSection(section, tierKey), {
      injector: this.injector,
    });
  }

  /**
   * Key of the tier to open for a blocked save: the first tier with a
   * problem, unless a tickets field above the list needs fixing first.
   */
  private invalidTierKey(): string | null {
    if (this.totalTicketsErrorShown() || this.maxTicketsErrorShown()) {
      return null;
    }
    const index = this.ticketTierError()?.index;
    if (index === null || index === undefined) return null;
    return this.ticketTiers().at(index)?.key ?? null;
  }

  private focusSection(
    section: EditorSectionId,
    tierKey: string | null = null,
  ): void {
    if (tierKey !== null && this.revealTierRow(tierKey)) return;
    const host = this.sectionHosts()
      .map((ref) => ref.nativeElement)
      .find((el) => el.getAttribute('data-value') === section);
    if (!host) return;
    const fields: Record<
      EditorSectionId,
      {invalid(): boolean; focusBoundControl(): void}[]
    > = {
      details: [
        this.eventForm.title(),
        this.eventForm.date(),
        this.eventForm.time(),
        this.eventForm.endTime(),
      ],
      tickets: [
        this.eventForm.totalTickets(),
        this.eventForm.maxTicketsPerUser(),
      ],
      access: [],
      description: [],
    };
    fields[section].find((field) => field.invalid())?.focusBoundControl();
    if (host.contains(this.document.activeElement)) return;
    host.querySelector<HTMLElement>('[data-slot="accordion-trigger"]')?.focus();
  }

  // ── When band: the end date follows the times until revealed ─────────
  private readonly endDayRevealed = linkedSignal<
    EventEditorSourceState,
    boolean
  >({
    source: this.editorSourceState,
    computation: (source, previous) =>
      source.loadedState
        ? needsEndDateField(source.loadedState.eventModel)
        : (previous?.value ?? false),
  });
  readonly endDayShown = this.endDayRevealed.asReadonly();
  readonly whenHelp = computed(() =>
    whenHelpText(this.eventModel(), this.endDayShown()),
  );

  revealEndDay(): void {
    this.endDayRevealed.set(true);
  }

  onStartDateChange(date: Date | null): void {
    this.followStartDay({date});
  }

  onStartTimeInput(time: string): void {
    this.followStartDay({time});
  }

  onEndTimeInput(endTime: string): void {
    this.followStartDay({endTime});
  }

  /** While the end date is hidden, keeps it on the day the times imply. */
  private followStartDay(patch: Partial<EventFormModel>): void {
    if (this.endDayShown()) return;
    this.eventModel.update((m) => withImpliedEndDate({...m, ...patch}));
  }

  // ── Ticket tiers and the buyer view ─────────────────────────────────
  /** Key of the tier row open in the tier editor (and selected in the buyer view). */
  readonly openTierKey = signal<string | null>(null);
  readonly tierStats = computed(() => this.event()?.ticketTierStats ?? {});
  readonly previewTiers = computed(() =>
    toPreviewTicketTiers(this.ticketTiers()),
  );
  readonly buyerViewShown = computed(() => this.openSection() === 'tickets');
  /** Who the buyer view stands in for; shared by the side panel and the sheet. */
  readonly previewAudience = signal<PreviewAudience>('vetted');

  private readonly tiersEditor = viewChild(EventTicketTiersEditorComponent);

  private readonly buyerSheetTemplate =
    viewChild<TemplateRef<unknown>>('buyerSheet');
  private buyerSheetRef: BraDialogRef<unknown> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.closeBuyerSheet());
  }

  /** Opens a tier's row from the buyer view, scrolls to it, and focuses its header. */
  openTier(key: string): void {
    this.showTier(key);
    afterNextRender(() => this.revealTierRow(key), {injector: this.injector});
  }

  private showTier(key: string): void {
    this.openSection.set('tickets');
    this.openTierKey.set(key);
  }

  /**
   * Scrolls a tier's row into view and focuses its first invalid field, or
   * its header when nothing in it is invalid. False when the row is missing.
   */
  private revealTierRow(key: string): boolean {
    const row = Array.from(
      this.host.nativeElement.querySelectorAll<HTMLElement>('[data-tier-key]'),
    ).find((element) => element.dataset['tierKey'] === key);
    if (!row) return false;
    const reduceMotion =
      this.document.defaultView?.matchMedia('(prefers-reduced-motion: reduce)')
        .matches ?? true;
    row.scrollIntoView({
      block: 'nearest',
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
    const target =
      row.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      row.querySelector<HTMLElement>('[data-slot="accordion-trigger"]');
    target?.focus({preventScroll: true});
    return true;
  }

  openBuyerSheet(): void {
    const template = this.buyerSheetTemplate();
    if (!template) return;
    this.buyerSheetRef = this.dialog.create({
      zTitle: 'what buyers see',
      zContent: template,
      zHideFooter: true,
      zVariant: 'sheet',
    });
  }

  closeBuyerSheet(): void {
    this.buyerSheetRef?.close();
    this.buyerSheetRef = null;
  }

  /**
   * Opens a tier picked in the sheet. The row is revealed once the sheet has
   * gone, since closing it returns focus to "[ see buyer view ]".
   */
  openTierFromSheet(key: string): void {
    const sheet = this.buyerSheetRef;
    this.showTier(key);
    this.closeBuyerSheet();
    if (!sheet) {
      afterNextRender(() => this.revealTierRow(key), {
        injector: this.injector,
      });
      return;
    }
    sheet.afterClosed$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.revealTierRow(key));
  }

  /** Asks the browser to confirm a reload or tab close while edits are unsaved. */
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.isDirty()) event.preventDefault();
  }

  /**
   * Clearing the end date from the picker must also drop the paired end time —
   * otherwise the leftover time trips the endDateTimePair validator and the
   * "cleared" state can never be saved.
   */
  onEndDateChange(date: Date | null): void {
    if (date !== null) return;
    this.eventModel.update((m) => (m.endTime === '' ? m : {...m, endTime: ''}));
  }

  setVisibility(visibility: EventVisibility): void {
    this.eventModel.update((m) => ({...m, visibility}));
  }

  preventNumericInputWheel(event: WheelEvent): void {
    // Native number inputs mutate on wheel while focused, which can silently
    // change prices or inventory while the user is trying to scroll the page.
    event.preventDefault();
    const target = event.currentTarget;
    if (target instanceof HTMLElement) {
      target.blur();
    }
  }

  /**
   * Marks the form submitted so every error shows. When it cannot be saved,
   * says why and opens the first section with a problem.
   */
  private readyToSave(): boolean {
    this.submitted.set(true);
    this.submitError.set(null);

    if (this.isCreateCommunityScopeBlocking()) {
      this.submitError.set(
        this.createCommunityScopeMessage() ??
          'Resolve the community scope before saving.',
      );
      this.revealFirstProblem();
      return false;
    }

    if (!this.isFormValid()) {
      this.submitError.set(
        firstFlaggedSection(this.sectionProblems()) === 'access'
          ? 'Choose a community for this event before saving. Go back to events and pick one.'
          : 'Fix the highlighted fields before saving.',
      );
      this.revealFirstProblem();
      return false;
    }
    return true;
  }

  save(status: 'draft' | 'published') {
    if (this.isSubmitting() || !this.readyToSave()) return;

    const shouldConfirmPublish =
      status === 'published' &&
      (this.isCreateMode() || this.event()?.status !== 'published');

    if (shouldConfirmPublish) {
      this.showPublishDialog.set(true);
    } else {
      void this.onSubmit(status);
    }
  }

  /** Called when the publish dialog emits a published event (user confirmed). */
  onPublished(announcement: PublishedEvent): void {
    void this.onSubmit('published', announcement);
  }

  async onSubmit(
    targetStatus: 'draft' | 'published' = 'published',
    announcement?: PublishedEvent,
  ) {
    if (this.isSubmitting() || !this.readyToSave()) return;

    // Edit mode requires existing event
    if (!this.isCreateMode() && !this.event()) {
      this.submitError.set(
        'Event data is still loading. Try again in a moment.',
      );
      return;
    }

    this.isSubmitting.set(true);

    // Create AbortController for upload cancellation on destroy or file change
    const abortController = new AbortController();
    this.uploadAbortController.set(abortController);
    const abortOnDestroy = this.destroyRef.onDestroy(() =>
      abortController.abort(),
    );

    try {
      const formValue = this.eventModel();
      const date = formValue.date;

      if (!date) {
        this.submitError.set('Choose an event date before saving.');
        return;
      }

      const tierDrafts = this.ticketTiers();
      const resolvedTiers = resolveTicketTierDrafts(tierDrafts);
      if (!resolvedTiers.valid) {
        this.submitError.set('Fix the highlighted fields before saving.');
        return;
      }
      const maxTicketsPerUser = parseOptionalWholeNumber(
        formValue.maxTicketsPerUser,
      );

      const endDateArg =
        formValue.endDate && formValue.endTime
          ? formatDateYmd(
              combineLocalEventDateTime(formValue.endDate, formValue.endTime),
            )
          : undefined;

      const trimmedLocation = formValue.location.trim();
      const trimmedDescription = formValue.description.trim();

      const baseArgs = {
        title: formValue.title,
        date: formatDateYmd(combineLocalEventDateTime(date, formValue.time)),
        ...(endDateArg !== undefined ? {endDate: endDateArg} : {}),
        // Present values only; the edit path re-adds an explicit `null` clear
        // for emptied fields (create omits them entirely).
        ...(trimmedLocation ? {location: trimmedLocation} : {}),
        ...(trimmedDescription ? {description: trimmedDescription} : {}),
        totalTickets: Math.trunc(Number(formValue.totalTickets)),
        ...(maxTicketsPerUser !== undefined ? {maxTicketsPerUser} : {}),
        status: targetStatus,
        visibility: formValue.visibility,
        announcement: targetStatus === 'published' ? announcement : undefined,
      };

      if (this.isCreateMode()) {
        this.uploadProgress.set(0);
        const createdEventId = await this.eventsService.createWithPoster(
          {
            ...baseArgs,
            ticketTiers: resolvedTiers.tiers,
            organizerId: formValue.organizerId as Id<'organizers'>,
          },
          this.posterFile() || undefined,
          (pct) => this.uploadProgress.set(pct),
          abortController.signal,
        );
        toast.success(
          targetStatus === 'draft'
            ? 'Draft saved successfully'
            : 'Event published successfully',
        );
        this.justSaved.set(true);
        await this.navigateToEventManagementAfterCreate(createdEventId);
      } else {
        this.uploadProgress.set(0);
        await this.eventsService.updateWithPoster(
          {
            id: this.event()!._id,
            ...baseArgs,
            // Explicit null clears a previously stored value; baseArgs omits
            // emptied optional fields, so the update path re-adds the clear.
            ...(endDateArg === undefined ? {endDate: null} : {}),
            ...(trimmedLocation ? {} : {location: null}),
            ...(trimmedDescription ? {} : {description: null}),
            // The tier list is a full replacement keyed by tier id, so send it
            // only when the organizer changed it. Resending an untouched list
            // could undo tier edits saved elsewhere since this page loaded.
            ...(this.ticketTiersChanged()
              ? {ticketTiers: resolvedTiers.tiers}
              : {}),
            ...(maxTicketsPerUser === undefined
              ? {maxTicketsPerUser: null}
              : {}),
            organizerId: (formValue.organizerId || undefined) as
              Id<'organizers'> | undefined,
          },
          this.posterFile() || undefined,
          (pct) => this.uploadProgress.set(pct),
          abortController.signal,
        );
        toast.success(
          targetStatus === 'draft'
            ? 'Draft saved successfully'
            : 'Event updated successfully',
        );
        this.posterFile.set(null);
        this.hasPosterChange.set(false);
        this.pristineModel.set(formValue);
        this.pristineTicketTiers.set(tierDrafts);
        // Wait for the refreshed event (including server-minted tier ids and
        // updated tier stats) before unlocking submit, so a rapid second save
        // cannot re-submit new tiers without ids or be clobbered mid-edit.
        try {
          const refreshed = await this.loadEditableEvent(this.event()!._id);
          if (!abortController.signal.aborted)
            this.editEventResource.set(refreshed);
        } catch (reloadErr) {
          logger.error('Error reloading event after save', reloadErr);
          if (!abortController.signal.aborted) this.editEventResource.reload();
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        logger.debug(
          'Upload aborted due to file change or component destruction',
        );
        return;
      }
      logger.error('Error saving event', err);
      let message = this.isCreateMode()
        ? 'Failed to create event'
        : 'Failed to update event';
      if (err instanceof ConvexError) {
        const convexMessage = extractConvexErrorMessage(err);
        if (convexMessage)
          message = humanizeSaveError(convexMessage) ?? convexMessage;
        this.restoreRefusedTierRemovals(err.data);
        this.revealTierSaveError(err.data);
      }
      this.submitError.set(message);
      toast.error(message);
    } finally {
      abortOnDestroy();
      this.uploadAbortController.set(null);
      this.isSubmitting.set(false);
      this.uploadProgress.set(null);
    }
  }

  /**
   * The server refuses to drop a tier that has tickets or open checkouts
   * ("…cannot be removed. Stop its sales instead."), with reason
   * `tier_in_use` and the refused `tierIds`. Those tiers come back, and the
   * first one opens, for the organizer to stop instead.
   */
  private restoreRefusedTierRemovals(data: unknown): void {
    if (!isRecord(data) || data['reason'] !== TICKET_TIER_IN_USE_REASON) return;
    const tierIds = data['tierIds'];
    if (!Array.isArray(tierIds)) return;
    const [firstKey] =
      this.tiersEditor()?.restoreRemovedTiers(
        tierIds.filter((id): id is string => typeof id === 'string'),
      ) ?? [];
    if (firstKey !== undefined) this.openTier(firstKey);
  }

  /**
   * A save error about the tier list opens tickets. When it names a tier,
   * that tier's row opens, scrolls into view, and takes focus.
   */
  private revealTierSaveError(data: unknown): void {
    if (!isRecord(data) || data['field'] !== 'ticketTiers') return;
    this.openSection.set('tickets');
    const index = data['tierIndex'];
    if (typeof index !== 'number' || index < 0) return;
    const tier = this.ticketTiers().at(index);
    if (tier) this.openTier(tier.key);
  }

  private async navigateToEventManagementAfterCreate(
    eventId: Id<'events'>,
  ): Promise<void> {
    const message = 'Event saved, but we could not open event management.';
    try {
      const queryParams = this.eventsListQueryParams();
      const didNavigate = await this.router.navigate(
        [this.eventManagementRoutePrefix, 'events', eventId, 'manage'],
        queryParams ? {queryParams} : undefined,
      );
      if (didNavigate === false) {
        this.submitError.set(message);
        toast.error(message);
      }
    } catch (error) {
      logger.error('Event saved but navigation failed', error);
      this.submitError.set(message);
      toast.error(message);
    }
  }

  /** Called by the poster uploader child when a file is selected or cleared. */
  onPosterFileChanged(file: File | null): void {
    this.uploadAbortController()?.abort();
    this.posterFile.set(file);
    this.hasPosterChange.set(file !== null);
  }
}
