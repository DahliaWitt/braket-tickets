import {ChangeDetectionStrategy, Component, input, output} from '@angular/core';

import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import type {TicketSalesStatus} from '@shared/domain/ticket-sales-status';

export type EventTicketSalesStatus = TicketSalesStatus | null;

@Component({
  selector: 'app-event-ticket-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardButtonComponent, ZardIconComponent],
  host: {
    class: 'block',
  },
  template: `
    @if (
      isSoldOut() &&
      resaleEnabled() &&
      resaleAvailable() > 0 &&
      canSeeResale() &&
      ticketSalesStatus() === 'active'
    ) {
      <div
        role="status"
        aria-live="polite"
        data-testid="resale-available-banner"
        class="flex items-center gap-2 rounded border border-primary/30 bg-primary/10 px-4 py-3 font-mono text-xs tracking-wider text-primary lowercase"
      >
        <z-icon zType="repeat" />
        <div>
          <span class="font-display tracking-wide uppercase"
            >{{ resaleAvailable()
            }}{{ resaleAvailableCapped() ? '+' : '' }} Resale Ticket{{
              resaleAvailable() > 1 || resaleAvailableCapped() ? 's' : ''
            }}
            Available</span
          >
        </div>
      </div>
    } @else if (isSoldOut()) {
      <div
        [attr.data-testid]="
          salesEnded() ? 'sales-ended-banner' : 'sold-out-banner'
        "
        class="sold-out-status-stack"
      >
        <div
          role="status"
          aria-live="polite"
          class="rounded border border-destructive/25 bg-destructive/10 px-4 py-4 text-destructive-text"
        >
          <div class="flex items-start gap-3">
            <z-icon zType="circle-alert" class="mt-0.5 h-4 w-4 shrink-0" />
            <div class="min-w-0 flex-1">
              @if (salesEnded()) {
                <p class="font-mono text-xs tracking-widest lowercase">
                  Sales Ended
                </p>
                <p class="mt-1 text-sm leading-relaxed text-foreground/75">
                  The organizer stopped ticket sales.
                </p>
              } @else {
                <p class="font-mono text-xs tracking-widest lowercase">
                  Sold Out
                </p>
                <p class="mt-1 text-sm leading-relaxed text-foreground/75">
                  No tickets are available right now.
                </p>
              }
            </div>
          </div>
        </div>

        @if (resaleEnabled() && !isSubscribedToResale() && canSeeResale()) {
          <button
            type="button"
            data-testid="resale-notify-btn"
            z-button
            zType="outline"
            class="group min-h-12 w-full justify-between border-primary/45 bg-primary/5 px-4 py-3 font-display text-sm tracking-wider text-primary uppercase hover:border-primary/70 hover:bg-primary/10"
            (click)="subscribeRequested.emit()"
            [zDisabled]="isSubscribing() || isSubscribedToResale()"
            [attr.aria-busy]="isSubscribing()"
            aria-label="Get notified when a resale ticket becomes available"
          >
            <span class="inline-flex min-w-0 items-center gap-2">
              @if (isSubscribing()) {
                <z-icon zType="loader-circle" class="animate-spin" />
                Subscribing...
              } @else {
                <z-icon zType="bell" />
                Get Notified
              }
            </span>
            @if (!isSubscribing()) {
              <z-icon
                zType="arrow-right"
                class="h-4 w-4 opacity-70 transition-transform group-hover:translate-x-0.5"
              />
            }
          </button>
        }

        @if (isSubscribedToResale() && canSeeResale()) {
          <div
            role="status"
            data-testid="resale-notify-subscribed"
            class="flex items-center justify-between gap-3 rounded border border-success/30 bg-success/10 px-4 py-3 text-success"
          >
            <span
              class="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs tracking-wider lowercase"
            >
              <z-icon zType="bell-ring" />
              You'll be notified when a resale ticket becomes available
            </span>
            <button
              type="button"
              z-button
              zType="ghost"
              zSize="sm"
              class="shrink-0 text-success hover:bg-destructive/10 hover:text-destructive-text"
              (click)="unsubscribeRequested.emit()"
              [zDisabled]="isUnsubscribing()"
              [attr.aria-busy]="isUnsubscribing()"
              aria-label="Unsubscribe from resale notifications"
              data-testid="unsubscribe-resale-btn"
            >
              @if (isUnsubscribing()) {
                <z-icon zType="loader-circle" class="animate-spin" />
              } @else {
                <z-icon zType="bell-off" />
              }
            </button>
          </div>
        }
      </div>
    } @else if (ticketSalesStatus() === 'paused') {
      <div
        class="rounded border border-warning/40 bg-warning/10 px-4 py-3"
        data-testid="paused-sales-banner"
      >
        <div
          class="flex items-center gap-2 font-mono text-xs tracking-wider text-foreground lowercase dark:text-warning"
        >
          <z-icon zType="clock" />
          Ticket Sales Are Paused
        </div>
        <p class="mt-1 text-xs text-muted-foreground">
          Sales temporarily paused by the organizer
        </p>
      </div>
    } @else if (ticketSalesStatus() === 'ended') {
      <div
        class="flex items-center gap-2 rounded border border-destructive/20 bg-destructive/10 px-4 py-3 font-mono text-xs tracking-wider text-destructive-text lowercase"
      >
        <z-icon zType="circle-alert" />
        Ticket Sales Have Ended
      </div>
    }
  `,
  styles: `
    .sold-out-status-stack {
      display: grid;
      gap: 12px;
    }
  `,
})
export class EventTicketStatusComponent {
  readonly ticketSalesStatus = input.required<EventTicketSalesStatus>();
  readonly isSoldOut = input.required<boolean>();
  /**
   * Every tier's sales are stopped. The server reports that as sold out, so
   * resale can open, but the banner says sales ended.
   */
  readonly salesEnded = input(false);
  readonly resaleEnabled = input.required<boolean>();
  readonly resaleAvailable = input.required<number>();
  readonly resaleAvailableCapped = input(false);
  readonly canSeeResale = input.required<boolean>();
  readonly isSubscribedToResale = input.required<boolean>();
  readonly isSubscribing = input.required<boolean>();
  readonly isUnsubscribing = input.required<boolean>();

  readonly subscribeRequested = output<void>();
  readonly unsubscribeRequested = output<void>();
}
