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
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  ZardAccordionComponent,
  ZardAccordionContentDirective,
  ZardAccordionItemComponent,
} from '@ui/components/composites/accordion/accordion.component';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {type EditableEvent} from '@/core/models/event.types';
import {type EventVisibility} from '@shared/domain/event-visibility';
import {
  getTicketTierNameKey,
  MAX_TICKET_TIERS_PER_EVENT,
  TICKET_TIER_PRESETS,
  type TicketTierId,
  type TicketTierPreset,
  type TicketTierValidationError,
} from '@shared/domain/ticket-tier';
import {
  createBlankTicketTierDraft,
  createTicketTierDrafts,
  describeTicketTierDraftPricing,
  parseTicketTierDraftLimit,
  parseTotalTickets,
  SALES_NOT_COUNTED,
  unsellableTicketCount,
  UNTITLED_TICKET_TIER_NAME,
  type TicketTierDraft,
} from '../event-editor.form-model';
import {
  EventTicketTierFormComponent,
  type TicketTierFormField,
} from './ticket-tier-form.component';
import {
  NO_EFFECT_NOW,
  ticketTierVisibilityMarker,
  type TicketTierVisibilityMarker,
} from './ticket-tier-visibility';
import {TicketTierVisibilityWarningsComponent} from './ticket-tier-visibility-warnings.component';

/** Sold count and removability per saved tier id, from `getForEdit`. */
export type TicketTierStatsById = EditableEvent['ticketTierStats'];

/** Quick-pick names offered for a tier with a blank name. */
export const TICKET_TIER_NAME_SUGGESTIONS: readonly string[] = [
  'Early bird',
  'General',
  'Door',
  'Supporter',
  'Community',
];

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
  /** "sales stopped, 12 sold" or "12 sold". */
  soldText: string;
  /** The count alone ("12 sold"), for layouts that put "sales stopped" apart. */
  soldCountText: string;
  soldOut: boolean;
  canDelete: boolean;
  deleteBlockedReason: string | null;
  error: TicketTierValidationError | null;
  /** Who the tier keeps out beyond its event, or null when it follows. */
  visibilityMarker: TicketTierVisibilityMarker | null;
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
    TicketTierVisibilityWarningsComponent,
    ZardAccordionComponent,
    ZardAccordionContentDirective,
    ZardAccordionItemComponent,
    ZardButtonComponent,
    ZardIconComponent,
  ],
  templateUrl: './ticket-tiers-editor.component.html',
})
export class EventTicketTiersEditorComponent {
  private readonly alertDialog = inject(BraAlertDialogService);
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
  readonly errors = input<readonly TicketTierValidationError[]>([]);
  /** Whether the list differs from what was loaded, so a preset would discard work. */
  readonly hasUnsavedChanges = input(false);
  /** Presets offered to the organizer. Built-ins today; per-community presets later. */
  readonly presets = input<readonly TicketTierPreset[]>(TICKET_TIER_PRESETS);
  /** The event's total tickets field, for non-blocking tier limit warnings. */
  readonly totalTickets = input<string | number | null>(null);
  /** The event's visibility as picked in the editor, saved or not. */
  readonly eventVisibility = input<EventVisibility>('private');
  /** The page tried to save, so every tier error shows. */
  readonly saveAttempted = input(false);

  readonly inputClasses = input.required<string>();
  readonly errorClasses = input.required<string>();

  /** The organizer asked to change the event's visibility from a warning. */
  readonly goToAccess = output();

  readonly maxTiers = MAX_TICKET_TIERS_PER_EVENT;
  protected readonly noEffectNow = NO_EFFECT_NOW;
  protected readonly presetsOpen = signal(false);
  // The toggle is a z-button host, so read its element, not the component.
  private readonly presetsToggle = viewChild<unknown, ElementRef<HTMLElement>>(
    'presetsToggle',
    {read: ElementRef},
  );

  /** Fields the organizer left, by tier key. */
  private readonly touchedFields = signal<
    ReadonlyMap<string, ReadonlySet<TicketTierFormField>>
  >(new Map());
  /** Tiers the organizer opened and then left; their errors all show. */
  private readonly visitedTiers = signal<ReadonlySet<string>>(new Set());
  private lastOpenTierKey: string | null = null;

  /** The most recent deletion, offered as "[ undo ]". */
  protected readonly lastRemoved = signal<RemovedTier | null>(null);
  /** Saved tiers deleted (or dropped by a preset) since the tiers loaded, oldest first. */
  private readonly removedSaved = signal<readonly RemovedTier[]>([]);
  /** Saved tier ids the server refused to drop on save, until fresh stats load. */
  private readonly refusedTierIds = signal<ReadonlySet<TicketTierId>>(
    new Set(),
  );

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
    const eventVisibility = this.eventVisibility();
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
        rowError !== null &&
        rowError.field === 'name' &&
        rowError.message === 'Tier names must be unique' &&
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
            : 'no subtext',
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
        soldCountText: sold,
        soldOut,
        canDelete,
        deleteBlockedReason: canDelete
          ? null
          : removable
            ? LAST_TIER_DELETE_REASON
            : IN_USE_TIER_DELETE_REASON,
        visibilityMarker: ticketTierVisibilityMarker(eventVisibility, tier),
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

  /**
   * Saved tiers the server may refuse to drop (tickets, open holds, or counts
   * not known yet). A preset keeps them instead of discarding them.
   */
  readonly lockedTiers = computed(() =>
    this.tiers().filter(
      (tier) => tier.id !== undefined && !this.isRemovable(tier),
    ),
  );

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

    // Leaving an open tier counts as touching all of it, so its errors show.
    effect(() => {
      const key = this.openTierKey();
      const left = this.lastOpenTierKey;
      this.lastOpenTierKey = key;
      if (left !== null && left !== key) {
        untracked(() =>
          this.visitedTiers.update((keys) => new Set(keys).add(left)),
        );
      }
    });

    // A reload (after a save) brings new stats; earlier deletions are final.
    effect(() => {
      this.tierStats();
      untracked(() => {
        this.lastRemoved.set(null);
        this.removedSaved.set([]);
        this.refusedTierIds.set(new Set());
      });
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

  /** Names offered to `key`'s tier: the fixed list minus names other tiers use. */
  protected nameSuggestions(key: string): string[] {
    const used = new Set(
      this.tiers()
        .filter((tier) => tier.key !== key)
        .map((tier) => getTicketTierNameKey(tier.name)),
    );
    return TICKET_TIER_NAME_SUGGESTIONS.filter(
      (name) => !used.has(getTicketTierNameKey(name)),
    );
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

  protected togglePresets(): void {
    this.presetsOpen.update((open) => !open);
  }

  /**
   * Starts the list from a preset. Saved tiers that cannot be removed stay at
   * the top and the preset's tiers follow, minus names those tiers already
   * use. Asks first when saved tiers or unsaved edits would be discarded.
   */
  applyPreset(preset: TicketTierPreset): void {
    const plan = this.planPreset(preset);
    if (!this.hasUnsavedChanges() && !plan.dropsSavedTiers) {
      this.replaceWithPreset(preset, plan);
      return;
    }
    const replaced = plan.dropsSavedTiers
      ? 'the saved tiers below'
      : 'the tiers below';
    const unsaved = this.hasUnsavedChanges()
      ? ', including your unsaved changes to them'
      : '';
    const kept =
      plan.locked.length > 0
        ? ' tiers that may have sales stay, and the preset adds its tiers after them.'
        : '';
    this.alertDialog.confirm({
      zTitle: 'replace ticket tiers',
      zDescription: `apply "${preset.name}"? it replaces ${replaced}${unsaved}.${kept}`,
      zOkText: 'replace tiers',
      zCancelText: 'keep my tiers',
      zOkDestructive: true,
      zMaskClosable: false,
      // Stats or the list may have changed while the dialog was open. Apply
      // only what the organizer agreed to; otherwise ask again.
      zOnOk: () => {
        const current = this.planPreset(preset);
        if (current.replacedSignature === plan.replacedSignature) {
          this.replaceWithPreset(preset, current);
        } else {
          this.applyPreset(preset);
        }
      },
    });
  }

  /** What applying `preset` to the current list would keep, replace, and add. */
  private planPreset(preset: TicketTierPreset): {
    locked: TicketTierDraft[];
    lockedKeys: ReadonlySet<string>;
    next: TicketTierDraft[];
    dropsSavedTiers: boolean;
    /** Kept and replaced tier keys, to tell whether the list changed. */
    replacedSignature: string;
  } {
    const locked = this.lockedTiers();
    const lockedKeys = new Set(locked.map((tier) => tier.key));
    const takenNames = new Set(
      locked.map((tier) => getTicketTierNameKey(tier.name)),
    );
    const added = createTicketTierDrafts(preset.tiers).filter(
      (tier) => !takenNames.has(getTicketTierNameKey(tier.name)),
    );
    const tiers = this.tiers();
    return {
      locked,
      lockedKeys,
      next: [...locked, ...added].slice(0, MAX_TICKET_TIERS_PER_EVENT),
      dropsSavedTiers: tiers.some(
        (tier) => tier.id !== undefined && !lockedKeys.has(tier.key),
      ),
      replacedSignature: JSON.stringify([
        locked.map((tier) => tier.key),
        tiers
          .filter((tier) => !lockedKeys.has(tier.key))
          .map((tier) => tier.key),
      ]),
    };
  }

  private replaceWithPreset(
    preset: TicketTierPreset,
    {
      lockedKeys,
      next,
    }: {lockedKeys: ReadonlySet<string>; next: TicketTierDraft[]},
  ): void {
    const dropped = this.rows()
      .map((row, index): RemovedTier => ({
        tier: row.tier,
        index,
        label: row.label,
      }))
      .filter(({tier}) => tier.id !== undefined && !lockedKeys.has(tier.key))
      // Recorded as if deleted from the bottom up, so each index holds.
      .reverse();
    this.removedSaved.update((list) => [...list, ...dropped]);
    this.lastRemoved.set(null);
    this.tiers.set(next);
    this.openTierKey.set(null);
    this.presetsOpen.set(false);
    // The [ use ] button is gone, so focus goes back to the toggle.
    afterNextRender(() => this.presetsToggle()?.nativeElement.focus(), {
      injector: this.injector,
    });
    const count = next.length === 1 ? '1 tier' : `${next.length} tiers`;
    void this.announcer.announce(
      `applied preset ${preset.name}. the list now has ${count}.`,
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
