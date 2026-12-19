import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {type EventVisibility} from '@shared/domain/event-visibility';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {type TicketTierDraft} from '../event-editor.form-model';
import {ticketTierVisibilityWarnings} from './ticket-tier-visibility';

/**
 * Non-blocking warnings about tier visibility as a whole (see
 * {@link ticketTierVisibilityWarnings}). Shown under the tier list and again
 * under the event's visibility options, since a change in either place can
 * cause them. Each warning suggests changing the event's visibility, so where
 * those options are elsewhere on the page it offers a way there. Renders
 * nothing when there is nothing to say.
 */
@Component({
  selector: 'app-ticket-tier-visibility-warnings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardButtonComponent, ZardIconComponent],
  host: {class: 'block space-y-2 empty:hidden', role: 'status'},
  template: `
    @for (warning of warnings(); track warning.id) {
      <div
        data-testid="ticket-tier-visibility-warning"
        [attr.data-warning]="warning.id"
        class="flex items-start gap-3 rounded-sm border border-warning/40 bg-warning/10 px-4 py-3"
      >
        <z-icon
          zType="triangle-alert"
          class="mt-0.5 size-4 shrink-0 text-warning"
          aria-hidden="true"
        />
        <div class="min-w-0 space-y-2.5">
          <p
            data-testid="ticket-tier-visibility-warning-text"
            class="text-xs leading-relaxed text-foreground"
          >
            <span class="sr-only">warning: </span>{{ warning.message }}
          </p>
          @if (offerAccessLink()) {
            <button
              z-button
              zType="outline"
              zSize="sm"
              type="button"
              data-testid="ticket-tier-visibility-warning-access"
              (click)="goToAccess.emit()"
              class="font-mono text-xs tracking-widest uppercase"
            >
              [ go to who can buy ]
            </button>
          }
        </div>
      </div>
    }
  `,
})
export class TicketTierVisibilityWarningsComponent {
  readonly eventVisibility = input.required<EventVisibility>();
  readonly tiers =
    input.required<
      readonly Pick<TicketTierDraft, 'visibility' | 'salesStopped'>[]
    >();
  /** Offer a button to the event's visibility options, which live elsewhere. */
  readonly offerAccessLink = input(false);

  /** The organizer asked to go to the event's visibility options. */
  readonly goToAccess = output();

  protected readonly warnings = computed(() =>
    ticketTierVisibilityWarnings(this.eventVisibility(), this.tiers()),
  );
}
