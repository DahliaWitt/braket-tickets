import {CurrencyPipe, DatePipe} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {toast} from 'ngx-sonner';
import {DEFAULT_SOURCE_LABEL} from '@shared/domain/import-rules';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {
  type EventManagementPurchase,
  type Guest,
  type ImportedTicketHolder,
} from '@/features/admin/models/event-management.model';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {
  ExportDialogComponent,
  type ExportDialogData,
} from '../export-dialog/export-dialog.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import type {BraStatusBadgeVariants} from '@ui/components/primitives/status-badge/status-badge.variants';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {extractConvexErrorMessage} from '@/core/utils/error-message.utils';
import {logger} from '@/utils/logger';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {formatEventDate} from '@/utils/event-date-format';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';
import {formatUsdCentsFixed} from '@shared/pricing/pricing-summary';

/**
 * An import batch grouped for display: its key, the source label (from the
 * first entry — one batch has one source), its entries, and the checked-in
 * count. Batch removal operates on the whole group.
 */
export interface ImportedBatchGroup {
  readonly batchKey: string;
  readonly sourceLabel: string;
  readonly entries: readonly ImportedTicketHolder[];
  readonly checkedInCount: number;
}

type PurchaseTicket = EventManagementPurchase['tickets'][number];

@Component({
  selector: 'app-event-management-purchases-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CurrencyPipe,
    DatePipe,
    BraStatusBadgeComponent,
    EmptyStateComponent,
    ZardButtonComponent,
    ZardCardComponent,
    ZardIconComponent,
    ZardTooltipDirective,
  ],
  templateUrl: './event-management-purchases-panel.component.html',
})
export class EventManagementPurchasesPanelComponent {
  private readonly adminEventsService = inject(AdminEventsService);
  private readonly dialogService = inject(BraDialogService);
  private readonly alertDialog = inject(BraAlertDialogService);
  private readonly browser = inject(BrowserPlatformService);

  /** Shared admin datetime format for both desktop and mobile timestamps. */
  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;

  private readonly ticketStatusVariants = {
    valid: 'success',
    used: 'muted',
    refunded: 'destructive',
    expired: 'warning',
  } satisfies Record<
    EventManagementPurchase['tickets'][number]['status'],
    NonNullable<BraStatusBadgeVariants['status']>
  >;

  readonly eventTitle = input.required<string>();
  readonly eventDate = input.required<string>();
  readonly purchases = input.required<EventManagementPurchase[]>();
  readonly guests = input<Guest[]>([]);
  readonly importedEntries = input<ImportedTicketHolder[]>([]);
  readonly dataChanged = output<void>();

  /** Entry currently being removed (id) — disables its row affordances. */
  readonly removingEntryId = signal<string | null>(null);
  /** Batch currently being removed (batchKey) — disables the batch affordance. */
  readonly removingBatchKey = signal<string | null>(null);

  /**
   * Imported entries grouped by their import batch, in stable creation order.
   * Each batch renders together so the "remove batch" affordance and its
   * checked-in warning apply to a coherent set.
   */
  readonly importedBatches = computed<ImportedBatchGroup[]>(() => {
    const byBatch = new Map<string, ImportedTicketHolder[]>();
    for (const entry of this.importedEntries()) {
      const existing = byBatch.get(entry.batchKey);
      if (existing) {
        existing.push(entry);
      } else {
        byBatch.set(entry.batchKey, [entry]);
      }
    }
    return [...byBatch.entries()].map(([batchKey, entries]) => ({
      batchKey,
      sourceLabel: entries[0]?.sourceLabel ?? DEFAULT_SOURCE_LABEL,
      entries,
      checkedInCount: entries.filter((e) => e.checkedInAt !== undefined).length,
    }));
  });

  readonly hasImportedEntries = computed(
    () => this.importedEntries().length > 0,
  );

  importedEntryActionLabel(entry: ImportedTicketHolder): string {
    const name = entry.name || entry.email || 'ticket holder';
    const email = entry.email && entry.email !== name ? `, ${entry.email}` : '';
    const ref = entry.externalRef ? `, ${entry.externalRef}` : '';
    return `${name}${email}${ref}`;
  }

  async removeImportedEntry(entry: ImportedTicketHolder): Promise<void> {
    // Refuse while ANY removal (single or batch) is in flight so a single-entry
    // delete can't race a batch delete that also contains this entry.
    if (this.removingEntryId() || this.removingBatchKey()) return;
    this.removingEntryId.set(entry._id);
    try {
      await this.adminEventsService.removeImportedEntry(entry._id);
      toast.success('external ticket removed');
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to remove imported ticket entry', error);
      toast.error("couldn't remove that ticket");
    } finally {
      this.removingEntryId.set(null);
    }
  }

  removeImportedBatch(batch: ImportedBatchGroup): void {
    // Refuse while ANY removal is in flight (see removeImportedEntry).
    if (this.removingEntryId() || this.removingBatchKey()) return;

    const count = batch.entries.length;
    const ticketLabel = count === 1 ? 'ticket' : 'tickets';
    const checkedIn = batch.checkedInCount;
    // A batch with checked-in entries is removable, but warn — the door totals
    // drop accordingly and the audit entry records the checked-in count.
    const warning =
      checkedIn > 0
        ? ` heads up: ${checkedIn} of these ${checkedIn === 1 ? 'has' : 'have'} already checked in. removing them takes them off the door count.`
        : '';

    this.alertDialog.confirm({
      zTitle: 'remove import batch',
      zDescription: `remove all ${count} external ${ticketLabel} from the "${batch.sourceLabel}" import?${warning} this can't be undone.`,
      zOkText: 'remove batch',
      zCancelText: 'keep them',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () => {
        void this.performBatchRemoval(batch);
      },
    });
  }

  private async performBatchRemoval(batch: ImportedBatchGroup): Promise<void> {
    // A single-entry removal may have started while the confirm dialog was open.
    if (this.removingEntryId() || this.removingBatchKey()) return;
    this.removingBatchKey.set(batch.batchKey);
    try {
      const result = await this.adminEventsService.removeImportedBatch(
        // The batch's entries all share one event; the panel is event-scoped.
        batch.entries[0]?.eventId ?? '',
        batch.batchKey,
      );
      toast.success(
        `removed ${result.removedCount} external ${result.removedCount === 1 ? 'ticket' : 'tickets'}`,
      );
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to remove imported ticket batch', error);
      toast.error("couldn't remove that batch");
    } finally {
      this.removingBatchKey.set(null);
    }
  }

  readonly isGeneratingPdf = signal<string | null>(null);
  readonly isRefunding = signal<string | null>(null);
  readonly isRefundingTicket = signal<string | null>(null);
  readonly refundingPurchaseIds = signal<Set<EventManagementPurchase['id']>>(
    new Set(),
  );
  readonly expandedPurchaseIds = signal<Set<EventManagementPurchase['id']>>(
    new Set(),
  );

  openExportDialog(): void {
    const dialogData: ExportDialogData = {
      purchases: this.purchases(),
      guests: this.guests(),
      importedEntries: this.importedEntries(),
      eventTitle: this.eventTitle(),
      eventDate: formatEventDate(this.eventDate(), 'fullDate') ?? undefined,
    };

    this.dialogService.create({
      zTitle: 'Export Attendee List',
      zDescription: `Export ${this.purchases().length + this.guests().length + this.importedEntries().length} attendees to CSV or PDF`,
      zContent: ExportDialogComponent,
      zData: dialogData,
      zHideFooter: true,
      zWidth: '420px',
    });
  }

  isPurchaseExpanded(purchaseId: EventManagementPurchase['id']): boolean {
    return this.expandedPurchaseIds().has(purchaseId);
  }

  togglePurchaseTickets(purchaseId: EventManagementPurchase['id']): void {
    this.expandedPurchaseIds.update((current) => {
      const next = new Set(current);
      if (next.has(purchaseId)) {
        next.delete(purchaseId);
      } else {
        next.add(purchaseId);
      }
      return next;
    });
  }

  canViewTicket(purchase: EventManagementPurchase): boolean {
    return Boolean(purchase.id);
  }

  async viewTicket(purchase: EventManagementPurchase): Promise<void> {
    if (this.isGeneratingPdf()) return;

    this.isGeneratingPdf.set(purchase.id);
    try {
      const pdfDataUrl = await this.adminEventsService.getTicketPdf(
        purchase.id,
      );
      if (!this.browser.openPdfPreview(pdfDataUrl, 'Ticket PDF')) {
        logger.error('Popup blocked');
        toast.error('popup blocked. allow popups to view the ticket');
      } else {
        toast.success('ticket pdf opened');
      }
    } catch (error) {
      logger.error('Failed to generate ticket PDF', error);
      toast.error('failed to generate ticket pdf');
    } finally {
      this.isGeneratingPdf.set(null);
    }
  }

  isPurchaseRefunding(purchaseId: EventManagementPurchase['id']): boolean {
    return this.refundingPurchaseIds().has(purchaseId);
  }

  private getRefundedAmountCents(purchase: EventManagementPurchase): number {
    if (purchase.refundedAmountCents !== undefined) {
      return Math.min(purchase.refundedAmountCents, purchase.amount);
    }

    if (purchase.tickets.length === 0) {
      return purchase.status === 'refunded' ? purchase.amount : 0;
    }

    const refundedTicketCount = purchase.tickets.filter(
      (ticket) => ticket.status === 'refunded',
    ).length;
    return Math.round(
      (refundedTicketCount / purchase.tickets.length) * purchase.amount,
    );
  }

  private getRemainingRefundableCents(
    purchase: EventManagementPurchase,
  ): number {
    return Math.max(0, purchase.amount - this.getRefundedAmountCents(purchase));
  }

  private getStandardRefundAmountCents(
    purchase: EventManagementPurchase,
  ): number {
    if (purchase.tickets.length === 0) return 0;

    const validTicketCount = purchase.tickets.filter((ticket) =>
      this.canRefundTicket(ticket),
    ).length;
    return Math.min(
      Math.round(
        (validTicketCount / purchase.tickets.length) * purchase.amount,
      ),
      this.getRemainingRefundableCents(purchase),
    );
  }

  protected canRefundTicket(ticket: PurchaseTicket): boolean {
    return ticket.status === 'valid' && ticket.refundState !== 'pending';
  }

  canRefundPayment(purchase: EventManagementPurchase): boolean {
    return (
      purchase.tickets.some((ticket) => this.canRefundTicket(ticket)) &&
      (purchase.amount === 0 || this.getStandardRefundAmountCents(purchase) > 0)
    );
  }

  canForceRefundAll(purchase: EventManagementPurchase): boolean {
    return (
      purchase.amount > 0 &&
      this.getRemainingRefundableCents(purchase) > 0 &&
      !purchase.tickets.some((ticket) => ticket.refundState === 'pending')
    );
  }

  protected ticketStatusLabel(ticket: PurchaseTicket): string {
    return ticket.refundState ? `refund ${ticket.refundState}` : ticket.status;
  }

  protected ticketStatusVariant(
    ticket: PurchaseTicket,
  ): NonNullable<BraStatusBadgeVariants['status']> {
    if (ticket.refundState === 'pending') return 'warning';
    if (ticket.refundState === 'failed') return 'destructive';
    return this.ticketStatusVariants[ticket.status];
  }

  protected isRefundedOrFailed(purchase: EventManagementPurchase): boolean {
    return (
      purchase.status === 'refunded' ||
      purchase.tickets.some((ticket) => ticket.refundState === 'failed')
    );
  }

  protected purchaseStatusLabel(purchase: EventManagementPurchase): string {
    const unpaid =
      purchase.tickets.find((ticket) => ticket.refundState === 'failed') ??
      purchase.tickets.find((ticket) => ticket.refundState);
    if (unpaid) return this.ticketStatusLabel(unpaid);
    return purchase.status === 'refunded' ? 'refunded' : purchase.tierName;
  }

  buyerActionLabel(purchase: EventManagementPurchase): string {
    const name = purchase.userName || purchase.userEmail || 'buyer';
    const email =
      purchase.userEmail && purchase.userEmail !== name
        ? `, ${purchase.userEmail}`
        : '';
    return `${name}${email}, order ${this.idSuffix(purchase.id)}`;
  }

  private startPurchaseRefund(purchaseId: EventManagementPurchase['id']): void {
    this.refundingPurchaseIds.update((current) => {
      const next = new Set(current);
      next.add(purchaseId);
      return next;
    });
  }

  private finishPurchaseRefund(
    purchaseId: EventManagementPurchase['id'],
  ): void {
    this.refundingPurchaseIds.update((current) => {
      if (!current.has(purchaseId)) return current;
      const next = new Set(current);
      next.delete(purchaseId);
      return next;
    });
  }

  refundPayment(purchase: EventManagementPurchase): void {
    if (
      this.isPurchaseRefunding(purchase.id) ||
      !this.canRefundPayment(purchase)
    )
      return;

    const standardRefundAmountCents =
      this.getStandardRefundAmountCents(purchase);
    const amount = formatUsdCentsFixed(standardRefundAmountCents);
    const ticketLabel = purchase.quantity === 1 ? 'ticket' : 'tickets';
    const isFree = purchase.amount === 0;

    this.alertDialog.confirm({
      zTitle: isFree ? 'Cancel Tickets' : 'Refund Payment',
      zDescription: isFree
        ? `Cancel ${purchase.quantity} ${ticketLabel} for ${purchase.userName}? This will invalidate the ticket${purchase.quantity === 1 ? '' : 's'} and cannot be undone.`
        : `Refund ${amount} to ${purchase.userName} for ${purchase.quantity} ${ticketLabel}? Only unused tickets will be refunded. This action cannot be undone.`,
      zOkText: isFree ? 'Cancel Tickets' : 'Refund Payment',
      zCancelText: isFree ? 'Keep Tickets' : 'Keep Payment',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () => {
        void this.performRefund(purchase, isFree);
      },
    });
  }

  forceRefundAll(purchase: EventManagementPurchase): void {
    if (
      this.isPurchaseRefunding(purchase.id) ||
      !this.canForceRefundAll(purchase)
    )
      return;

    const remainingAmountCents = this.getRemainingRefundableCents(purchase);
    const amount = formatUsdCentsFixed(remainingAmountCents);
    const ticketLabel = purchase.quantity === 1 ? 'ticket' : 'tickets';
    const isFullBalance = remainingAmountCents === purchase.amount;
    const hasUnrefundedTickets = purchase.tickets.some(
      (ticket) => ticket.status !== 'refunded',
    );

    this.alertDialog.confirm({
      zTitle: 'Force Refund All',
      zDescription:
        `${isFullBalance ? 'Refund the full' : 'Refund the remaining'} ${amount} ${isFullBalance ? 'payment' : 'balance'} for ${purchase.quantity} ${ticketLabel} purchased by ${purchase.userName}? ` +
        `${hasUnrefundedTickets ? 'This also invalidates any tickets that were already used, and processor fees will not be recovered.' : 'Processor fees will not be recovered.'} This action cannot be undone.`,
      zOkText: 'Force Refund All',
      zCancelText: 'Keep Payment',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () => {
        void this.performForceRefundAll(purchase);
      },
    });
  }

  private announceRefund(
    status: Awaited<ReturnType<AdminEventsService['refundPayment']>>,
    paidMessage: string,
  ): void {
    if (status === 'pending') {
      toast.info('refund pending', {
        description:
          "stripe hasn't paid it yet. the ticket can't be used until it does.",
      });
      return;
    }
    toast.success(paidMessage);
  }

  private async performRefund(
    purchase: EventManagementPurchase,
    isFree: boolean,
  ): Promise<void> {
    if (this.isPurchaseRefunding(purchase.id)) return;

    this.startPurchaseRefund(purchase.id);
    this.isRefunding.set(purchase.id);
    try {
      const status = await this.adminEventsService.refundPayment(purchase.id);
      this.announceRefund(
        status,
        isFree ? 'tickets cancelled' : 'payment refunded',
      );
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to refund payment', error);
      toast.error(
        extractConvexErrorMessage(error) ??
          (isFree ? 'failed to cancel tickets' : 'failed to refund payment'),
      );
    } finally {
      this.isRefunding.set(null);
      this.finishPurchaseRefund(purchase.id);
    }
  }

  private async performForceRefundAll(
    purchase: EventManagementPurchase,
  ): Promise<void> {
    if (this.isPurchaseRefunding(purchase.id)) return;

    this.startPurchaseRefund(purchase.id);
    this.isRefunding.set(purchase.id);
    try {
      const status = await this.adminEventsService.forceRefundAll(purchase.id);
      this.announceRefund(status, 'full payment refunded');
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to force refund payment', error);
      toast.error(
        extractConvexErrorMessage(error) ?? 'failed to force refund payment',
      );
    } finally {
      this.isRefunding.set(null);
      this.finishPurchaseRefund(purchase.id);
    }
  }

  refundPurchaseTicket(
    purchase: EventManagementPurchase,
    ticket: EventManagementPurchase['tickets'][number],
  ): void {
    if (!this.canRefundTicket(ticket) || this.isPurchaseRefunding(purchase.id))
      return;

    const perTicketAmount =
      purchase.quantity > 0
        ? Math.min(
            Math.round(purchase.amount / purchase.quantity),
            this.getRemainingRefundableCents(purchase),
          )
        : 0;
    const isFree = perTicketAmount === 0;
    const amount = formatUsdCentsFixed(perTicketAmount);

    this.alertDialog.confirm({
      zTitle: isFree ? 'Cancel Ticket' : 'Refund Ticket',
      zDescription: isFree
        ? `Cancel one ticket for ${purchase.userName}? This will invalidate this ticket and cannot be undone.`
        : `Refund ${amount} for one ticket from ${purchase.userName}? This action cannot be undone.`,
      zOkText: isFree ? 'Cancel Ticket' : 'Refund Ticket',
      zCancelText: 'Keep Ticket',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () => {
        void this.performSingleTicketRefund(ticket.id, purchase.id, isFree);
      },
    });
  }

  private async performSingleTicketRefund(
    ticketId: EventManagementPurchase['tickets'][number]['id'],
    purchaseId: EventManagementPurchase['id'],
    isFree: boolean,
  ): Promise<void> {
    if (this.isPurchaseRefunding(purchaseId)) return;

    this.startPurchaseRefund(purchaseId);
    this.isRefundingTicket.set(ticketId);
    try {
      const status = await this.adminEventsService.refundTicket(ticketId);
      this.announceRefund(
        status,
        isFree ? 'ticket cancelled' : 'ticket refunded',
      );
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Single ticket refund failed', error);
      toast.error(
        extractConvexErrorMessage(error) ?? 'failed to refund ticket',
      );
    } finally {
      this.isRefundingTicket.set(null);
      this.finishPurchaseRefund(purchaseId);
    }
  }

  private idSuffix(id: string): string {
    return (id.length <= 8 ? id : id.slice(-6)).toUpperCase();
  }
}
