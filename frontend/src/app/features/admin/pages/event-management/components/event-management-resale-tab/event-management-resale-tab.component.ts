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
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {
  type ResaleListing,
  type ResaleMetrics,
} from '@/features/admin/models/event-management.model';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {logger} from '@/utils/logger';
import {readInputValue} from '@ui/utils/dom-event';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';

@Component({
  selector: 'app-event-management-resale-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CurrencyPipe,
    DatePipe,
    ZardButtonComponent,
    ZardCardComponent,
    ZardTooltipDirective,
    EmptyStateComponent,
  ],
  templateUrl: './event-management-resale-tab.component.html',
})
export class EventManagementResaleTabComponent {
  private readonly adminEventsService = inject(AdminEventsService);
  private readonly resaleService = inject(ResaleService);
  private readonly alertDialog = inject(BraAlertDialogService);

  /** Shared admin datetime format for both desktop and mobile timestamps. */
  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;

  readonly eventId = input.required<string>();
  readonly resaleListings = input<ResaleListing[]>([]);
  readonly resaleMetrics = input<ResaleMetrics | null>(null);
  readonly resaleEnabled = input(false);
  readonly resaleFeePct = input<number | null>(null);
  readonly dataChanged = output<void>();

  readonly resaleListingCount = input(0);
  readonly feeLocked = computed(() => this.resaleListingCount() > 0);
  readonly lostProcessingFeesCents = computed(() => {
    const value = this.resaleMetrics()?.totalLostProcessingFeesCents ?? 0;
    return value === 0 ? 0 : -Math.abs(value);
  });

  readonly isUpdatingResaleSettings = signal(false);
  readonly isCancellingListing = signal<string | null>(null);

  async toggleResaleEnabled(): Promise<void> {
    if (this.isUpdatingResaleSettings()) return;

    await this.saveResaleSettings({resaleEnabled: !this.resaleEnabled()});
  }

  confirmCancelQueue(): void {
    const count = this.resaleListingCount();
    if (!count || this.isUpdatingResaleSettings() || this.isCancellingListing())
      return;
    const newestCreationTime = this.resaleListings().reduce(
      (newest, listing) =>
        listing.status === 'listed' || listing.status === 'pending'
          ? Math.max(newest, listing._creationTime)
          : newest,
      0,
    );
    this.alertDialog.confirm({
      zTitle: `Cancel ${count} resale ${count === 1 ? 'listing' : 'listings'}?`,
      zDescription:
        'New listings will stop. Buyers already in checkout can finish. Everyone else keeps their ticket and gets an email when their listing is cancelled.',
      zOkText: 'Cancel queue',
      zCancelText: 'Keep queue',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () =>
        this.saveResaleSettings({
          resaleEnabled: false,
          cancelResaleQueue: {count, newestCreationTime},
        }),
    });
  }

  private async saveResaleSettings(
    settings: Parameters<AdminEventsService['updateResaleSettings']>[1],
  ): Promise<void> {
    if (this.isUpdatingResaleSettings()) return;
    this.isUpdatingResaleSettings.set(true);
    try {
      await this.adminEventsService.updateResaleSettings(
        this.eventId(),
        settings,
      );
      toast.success(
        settings.resaleEnabled
          ? 'New resale listings enabled'
          : settings.cancelResaleQueue
            ? 'Queue cancellation started'
            : 'New resale listings stopped',
      );
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to update resale settings', error);
      toast.error(extractErrorMessage(error));
      this.dataChanged.emit();
    } finally {
      this.isUpdatingResaleSettings.set(false);
    }
  }

  async onResaleFeeInput(event: Event): Promise<void> {
    if (this.feeLocked() || this.isUpdatingResaleSettings()) return;
    const valueInput = readInputValue(event.target);
    if (valueInput === null) return;

    const value = parseFloat(valueInput);
    if (isNaN(value) || value < 0 || value > 100) return;

    this.isUpdatingResaleSettings.set(true);
    try {
      await this.adminEventsService.updateResaleSettings(this.eventId(), {
        resaleFeePct: value,
      });
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to update resale fee', error);
      toast.error(extractErrorMessage(error));
      if (event.target instanceof HTMLInputElement) {
        event.target.value = String(this.resaleFeePct() ?? 0);
      }
      this.dataChanged.emit();
    } finally {
      this.isUpdatingResaleSettings.set(false);
    }
  }

  /**
   * Cancelling a listing acts on a third party's (the seller's) intent, so it
   * always confirms first, naming the seller.
   */
  adminCancelListing(listing: ResaleListing): void {
    if (listing.status !== 'listed' || this.isCancellingListing()) return;

    const seller = listing.sellerName || 'this seller';
    this.alertDialog.confirm({
      zTitle: 'cancel resale listing',
      zDescription: `take ${seller}'s ticket off the resale queue? they keep their ticket, but it will no longer be offered for resale.`,
      zOkText: 'cancel listing',
      zCancelText: 'keep listing',
      zOkDestructive: true,
      zMaskClosable: false,
      // Returning the promise lets tests (and future callers) await the work.
      zOnOk: () => this.performCancelListing(listing._id),
    });
  }

  private async performCancelListing(listingId: string): Promise<void> {
    if (this.isCancellingListing()) return;

    this.isCancellingListing.set(listingId);
    try {
      await this.resaleService.cancelResaleListing(listingId);
      toast.success('resale listing cancelled');
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to cancel resale listing', error);
      toast.error(extractErrorMessage(error));
    } finally {
      this.isCancellingListing.set(null);
    }
  }
}
