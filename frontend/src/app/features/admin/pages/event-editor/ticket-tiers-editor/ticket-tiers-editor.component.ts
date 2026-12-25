import {LiveAnnouncer} from '@angular/cdk/a11y';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  model,
  signal,
  untracked,
} from '@angular/core';
import {
  ZardAccordionComponent,
  ZardAccordionContentDirective,
  ZardAccordionItemComponent,
} from '@ui/components/composites/accordion/accordion.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {type EditableEvent} from '@/core/models/event.types';
import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import {
  getTicketTierNameKey,
  MAX_TICKET_TIERS_PER_EVENT,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import {
  createBlankTicketTierDraft,
  describeTicketTierDraftPricing,
  parseTicketTierDraftLimit,
  parseTotalTickets,
  SALES_NOT_COUNTED,
  unsellableTicketCount,
  UNTITLED_TICKET_TIER_NAME,
  vettedOnlyTierShare,
  type TicketTierDraft,
  type TicketTierDraftError,
} from '../event-editor.form-model';
import {
  EventTicketTierFormComponent,
  type TicketTierFormField,
} from './ticket-tier-form.component';

/** Sold count and removability per saved tier id, from `getForEdit`. */
export type TicketTierStatsById = EditableEvent['ticketTierStats'];

/** Shown in place of "delete tier" on the only tier. */
export const LAST_TIER_DELETE_REASON =
  'an event needs at least one tier, so this one cannot be deleted.';
/** Shown in place of "delete tier" on a saved tier the server may refuse to drop. */
export const IN_USE_TIER_DELETE_REASON =
  'this tier may have tickets or checkouts in progress, so it cannot be deleted. stop its sales instead.';

const NO_FIELDS_TOUCHED: ReadonlySet<TicketTierFormField> = new Set();

interface TierRow {
  tier: TicketTierDraft;
  /** Visible name: the typed name, or "untitled tier". */
  displayName: string;
  /** Name for accessible labels: the typed name, or "tier 3". */
  label: string;
  summary: string;
  price: string;
  /** Whether the row price is a price, a blank one, or one filled in wrong. */
  priceState: 'complete' | 'incomplete' | 'invalid';
  /** Null while the event's per-tier counts are not built yet. */
  soldCount: number | null;
  soldText: string;
  soldOut: boolean;
  canDelete: boolean;
  deleteBlockedReason: string | null;
  error: TicketTierDraftError | null;
  /** Whether the collapsed row may mark `error` yet. */
  errorShown: boolean;
  touched: ReadonlySet<TicketTierFormField>;
  revealErrors: boolean;
}

/** A deleted tier and where it sat, so it can come back. */
interface RemovedTier {
  tier: TicketTierDraft;
  index: number;
  label: string;
}

/**
 * The event editor's ticket tier list: compact rows that open in place, one
 * at a time, with reorder buttons that work on closed rows. Holds no tier
 * state; the parent owns the drafts so dirty tracking and save read one
 * source, and the open row's form is rebuilt from them on every open.
 */
@Component({
  selector: 'app-event-ticket-tiers-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EventTicketTierFormComponent,
    ZardAccordionComponent,
    ZardAccordionContentDirective,
    ZardAccordionItemComponent,
    ZardButtonComponent,
    ZardIconComponent,
  ],
  templateUrl: './ticket-tiers-editor.component.html',
})
export class EventTicketTiersEditorComponent {
  private readonly announcer = inject(LiveAnnouncer);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly tiers = model.required<TicketTierDraft[]>();
  /** Key of the draft whose row is open, or null. */
  readonly openTierKey = model<string | null>(null);
  /** Sold count and removability by saved tier id. Unsaved drafts have none. */
  readonly tierStats = input<TicketTierStatsById>({});
  /**
   * Validation problems from the parent's shared-rule check: at most one
   * without an index (the list) and one per tier.
   */
  readonly errors = input<readonly TicketTierDraftError[]>([]);
  /** The event's total tickets field, for non-blocking tier limit warnings. */
  readonly totalTickets = input<string | number | null>(null);
  /** The event's visibility as picked in the editor, saved or not. */
  readonly eventVisibility = input<EventVisibility>(EVENT_VISIBILITY.PRIVATE);
  /** Platform-owned events pay no platform fee. */
  readonly isPlatformOrganizer = input(false);
  /** The page tried to save, so every tier error shows. */
  readonly saveAttempted = input(false);

  readonly inputClasses = input.required<string>();
  readonly errorClasses = input.required<string>();

  readonly maxTiers = MAX_TICKET_TIERS_PER_EVENT;

  /** Fields the organizer left, by tier key. */
  private readonly touchedFields = signal<
    ReadonlyMap<string, ReadonlySet<TicketTierFormField>>
  >(new Map());
  /** Tiers the organizer opened and then left; their errors all show. */
  private readonly visitedTiers = linkedSignal<
    string | null,
    ReadonlySet<string>
  >({
    source: this.openTierKey,
    computation: (key, previous) => {
      const prevKey = previous?.source ?? null;
      const visited = previous?.value ?? new Set<string>();
      if (prevKey !== null && prevKey !== key) {
        return new Set(visited).add(prevKey);
      }
      return visited;
    },
  });

  /** The most recent deletion, offered as "[ undo ]". Resets when fresh stats load. */
  protected readonly lastRemoved = linkedSignal<
    TicketTierStatsById,
    RemovedTier | null
  >({
    source: this.tierStats,
    computation: () => null,
  });
  /** Saved tiers deleted since the tiers loaded, oldest first. Resets on stats reload. */
  private readonly removedSaved = linkedSignal<
    TicketTierStatsById,
    readonly RemovedTier[]
  >({
    source: this.tierStats,
    computation: () => [],
  });
  /** Saved tier ids the server refused to drop on save, until fresh stats load. */
  private readonly refusedTierIds = linkedSignal<
    TicketTierStatsById,
    ReadonlySet<TicketTierId>
  >({
    source: this.tierStats,
    computation: () => new Set(),
  });

  /**
   * Saved tiers deleted in the editor that the server still has, so a save
   * that the server refuses can put the refused ones back.
   */
  readonly restorableTiers = computed(() => {
    const stats = this.tierStats();
    const listed = new Set(this.tiers().map((tier) => tier.key));
    return this.removedSaved().filter(
      ({tier}) =>
        tier.id !== undefined &&
        Object.hasOwn(stats, tier.id) &&
        !listed.has(tier.key),
    );
  });

  protected readonly capacity = computed(() =>
    parseTotalTickets(this.totalTickets()),
  );

  /** Vetted-only tiers narrow who can buy only on a public event. */
  protected readonly eventIsPublic = computed(
    () => this.eventVisibility() === EVENT_VISIBILITY.PUBLIC,
  );

  /**
   * A public event whose every on-sale tier is vetted only sells to nobody
   * else. A warning only; the organizer may mean it.
   */
  protected readonly allOnSaleVettedOnly = computed(
    () => this.eventIsPublic() && vettedOnlyTierShare(this.tiers()) === 'all',
  );

  readonly canAddTier = computed(
    () => this.tiers().length < MAX_TICKET_TIERS_PER_EVENT,
  );
  readonly listError = computed(
    () => this.errors().find((error) => error.index === null)?.message ?? null,
  );

  private readonly errorByIndex = computed(
    () =>
      new Map(
        this.errors()
          .filter((error) => error.index !== null)
          .map((error) => [error.index, error] as const),
      ),
  );

  protected readonly rows = computed<TierRow[]>(() => {
    const tiers = this.tiers();
    const stats = this.tierStats();
    const errorByIndex = this.errorByIndex();
    const touchedByKey = this.touchedFields();
    const visited = this.visitedTiers();
    const saveAttempted = this.saveAttempted();
    const interactedNameKeys = new Set<string>();
    for (const tier of tiers) {
      if (
        visited.has(tier.key) ||
        (touchedByKey.get(tier.key)?.size ?? 0) > 0
      ) {
        const key = getTicketTierNameKey(tier.name);
        if (key !== '') interactedNameKeys.add(key);
      }
    }
    return tiers.map((tier, index) => {
      const tierStats = tier.id === undefined ? undefined : stats[tier.id];
      // Unsaved tiers have sold nothing; a saved tier's null count is unknown.
      const soldCount = tierStats ? tierStats.soldCount : 0;
      const limit = parseTicketTierDraftLimit(tier.limit);
      const soldOut =
        soldCount !== null && limit !== null && soldCount >= limit;
      const sold =
        soldCount === null
          ? SALES_NOT_COUNTED
          : limit !== null
            ? `${soldCount} of ${limit} sold`
            : `${soldCount} sold`;
      const pricing = describeTicketTierDraftPricing(tier);
      const name = tier.name.trim();
      const removable = this.isRemovable(tier);
      const canDelete = tiers.length > 1 && removable;
      const touched = touchedByKey.get(tier.key) ?? NO_FIELDS_TOUCHED;
      const rowError = errorByIndex.get(index) ?? null;
      const duplicateInteracted =
        rowError?.code === 'duplicate_name' &&
        interactedNameKeys.has(getTicketTierNameKey(tier.name));
      const revealErrors =
        saveAttempted || visited.has(tier.key) || duplicateInteracted;
      return {
        tier,
        displayName: name || UNTITLED_TICKET_TIER_NAME,
        label: name || `tier ${index + 1}`,
        summary:
          tier.showDescription && tier.description.trim() !== ''
            ? tier.description.trim()
            : '',
        price: pricing.complete
          ? pricing.rowPrice
          : pricing.incomplete
            ? 'no price yet'
            : 'fix the price',
        priceState: pricing.complete
          ? 'complete'
          : pricing.incomplete
            ? 'incomplete'
            : 'invalid',
        soldCount,
        soldText: tier.salesStopped ? `sales stopped, ${sold}` : sold,
        soldOut,
        canDelete,
        deleteBlockedReason: canDelete
          ? null
          : removable
            ? LAST_TIER_DELETE_REASON
            : IN_USE_TIER_DELETE_REASON,
        error: rowError,
        errorShown: rowError !== null && (revealErrors || touched.size > 0),
        touched,
        revealErrors,
      };
    });
  });

  /**
   * Tickets no tier can sell because every on-sale tier has a limit and the
   * limits fall short of total tickets. A warning only; the server accepts it.
   */
  protected readonly capacityWarning = computed(() => {
    const capacity = this.capacity();
    const shortfall = unsellableTicketCount(
      this.rows().map((row) => ({
        limit: parseTicketTierDraftLimit(row.tier.limit),
        soldCount: row.soldCount,
        salesStopped: row.tier.salesStopped,
      })),
      capacity,
    );
    return shortfall && capacity !== null
      ? `tier limits add up to ${shortfall.sellable} of ${capacity} total tickets, so ${shortfall.unsellable} cannot be sold. raise a tier limit or lower total tickets.`
      : null;
  });

  constructor() {
    // Keep the open key pointing at a tier that exists, e.g. after the
    // parent reloads the list and new drafts come back with saved ids.
    effect(() => {
      const key = this.openTierKey();
      const tiers = this.tiers();
      if (key !== null && !tiers.some((tier) => tier.key === key)) {
        untracked(() => this.openTierKey.set(null));
      }
    });
  }

  /**
   * Puts back the saved tiers with these ids that were deleted in the editor
   * and the server still has, at their old positions, as they were when
   * deleted. For the page to call when a save fails because the server
   * refused to drop those tiers ("…cannot be removed. Stop its sales
   * instead."). Returns the keys of the tiers that came back.
   */
  restoreRemovedTiers(tierIds: readonly TicketTierId[]): string[] {
    const ids = new Set(tierIds);
    // Newest first: each index is where the tier sat when it was deleted.
    // Ignore the tier-count cap here so a refused in-use tier is never dropped
    // silently when the organizer filled all 10 slots after deleting it.
    const restored = this.insertTiers(
      this.restorableTiers()
        .filter(({tier}) => tier.id !== undefined && ids.has(tier.id))
        .reverse(),
      {enforceCap: false},
    );
    if (ids.size > 0) {
      this.refusedTierIds.update((existing) => {
        const next = new Set(existing);
        for (const id of ids) next.add(id);
        return next;
      });
    }
    if (restored.length > 0) {
      const restoredKeys = new Set(restored.map(({tier}) => tier.key));
      this.removedSaved.update((removed) =>
        removed.filter(({tier}) => !restoredKeys.has(tier.key)),
      );
      const last = this.lastRemoved();
      if (last && restoredKeys.has(last.tier.key)) this.lastRemoved.set(null);
      const labels = this.rows()
        .filter((row) => restoredKeys.has(row.tier.key))
        .map((row) => row.label);
      void this.announcer.announce(`${labels.join(', ')} restored`, 'polite');
    }
    return restored.map(({tier}) => tier.key);
  }

  /** Brings back the most recently deleted tier. */
  protected undoRemove(): void {
    const last = this.lastRemoved();
    if (!last) return;
    const [restored] = this.insertTiers([last]);
    if (!restored) return;
    this.lastRemoved.set(null);
    this.removedSaved.update((removed) =>
      removed.filter(({tier}) => tier.key !== last.tier.key),
    );
    this.focusTrigger(last.tier.key);
    void this.announcer.announce(`${last.label} restored`, 'polite');
  }

  /** Inserts removed tiers at their old positions while there is room. */
  private insertTiers(
    removed: readonly RemovedTier[],
    options?: {enforceCap?: boolean},
  ): RemovedTier[] {
    const enforceCap = options?.enforceCap ?? true;
    const next = [...this.tiers()];
    const inserted: RemovedTier[] = [];
    for (const entry of removed) {
      if (enforceCap && next.length >= MAX_TICKET_TIERS_PER_EVENT) break;
      if (next.some((tier) => tier.key === entry.tier.key)) continue;
      next.splice(Math.min(entry.index, next.length), 0, entry.tier);
      inserted.push(entry);
    }
    if (inserted.length > 0) this.tiers.set(next);
    return inserted;
  }

  protected markTouched(key: string, field: TicketTierFormField): void {
    this.touchedFields.update((byKey) => {
      const next = new Map(byKey);
      next.set(key, new Set(byKey.get(key)).add(field));
      return next;
    });
  }

  protected replaceTier(next: TicketTierDraft): void {
    this.tiers.update((tiers) =>
      tiers.map((tier) => (tier.key === next.key ? next : tier)),
    );
  }

  addTier(): void {
    if (!this.canAddTier()) return;
    const tier = createBlankTicketTierDraft();
    this.tiers.update((tiers) => [...tiers, tier]);
    this.openTierKey.set(tier.key);
    this.focusAfterRender(tier.key, '[data-testid="ticket-tier-name"]');
  }

  protected removeTier(key: string): void {
    const tiers = this.tiers();
    const index = tiers.findIndex((tier) => tier.key === key);
    const row = this.rows()[index];
    if (index < 0 || !row?.canDelete) return;
    const remaining = tiers.filter((tier) => tier.key !== key);
    this.tiers.set(remaining);
    if (this.openTierKey() === key) this.openTierKey.set(null);
    const removed: RemovedTier = {tier: row.tier, index, label: row.label};
    this.lastRemoved.set(removed);
    if (row.tier.id !== undefined) {
      this.removedSaved.update((list) => [...list, removed]);
    }
    const neighbour = remaining[Math.min(index, remaining.length - 1)];
    this.focusTrigger(neighbour.key);
    void this.announcer.announce(
      `${row.label} deleted. undo is after the tier list.`,
      'polite',
    );
  }

  protected closeTier(key: string): void {
    if (this.openTierKey() === key) this.openTierKey.set(null);
    this.focusTrigger(key);
  }

  /** Moves a tier one place; the open row stays open and keeps its key. */
  protected moveTier(key: string, offset: -1 | 1): void {
    const tiers = this.tiers();
    const index = tiers.findIndex((tier) => tier.key === key);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= tiers.length) return;
    const next = [...tiers];
    [next[index], next[target]] = [next[target], next[index]];
    this.tiers.set(next);

    // Keep focus on the arrow that was pressed, or its sibling once the row
    // reaches an end and that arrow is disabled.
    const atEnd = offset === -1 ? target === 0 : target === next.length - 1;
    const direction = (offset === -1) !== atEnd ? 'up' : 'down';
    this.focusAfterRender(key, `[data-testid="ticket-tier-move-${direction}"]`);
    const label = this.rows()[target]?.label ?? '';
    void this.announcer.announce(
      `${label} moved to position ${target + 1} of ${next.length}`,
      'polite',
    );
  }

  /** Unknown or missing stats count as "cannot remove". */
  private isRemovable(tier: TicketTierDraft): boolean {
    if (tier.id === undefined) return true;
    if (this.refusedTierIds().has(tier.id)) return false;
    return this.tierStats()[tier.id]?.canRemove === true;
  }

  private focusTrigger(key: string): void {
    this.focusAfterRender(key, '[data-slot="accordion-trigger"]');
  }

  /** Focuses `selector` inside `key`'s row once the list has re-rendered. */
  private focusAfterRender(key: string, selector: string): void {
    afterNextRender(
      () => {
        const row = Array.from(
          this.host.nativeElement.querySelectorAll<HTMLElement>(
            '[data-tier-key]',
          ),
        ).find((element) => element.dataset['tierKey'] === key);
        const target = row?.querySelector(selector);
        if (target instanceof HTMLElement) target.focus();
      },
      {injector: this.injector},
    );
  }
}
