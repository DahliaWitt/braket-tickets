import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import {type EventVisibility} from '@shared/domain/event-visibility';
import {type TicketTierDraft} from '../event-editor.form-model';
import {ticketTierVisibilityWarnings} from './ticket-tier-visibility';

/**
 * Non-blocking warnings about tier visibility as a whole (see
 * {@link ticketTierVisibilityWarnings}). Shown under the tier list and again
 * under the event's visibility options, since a change in either place can
 * cause them. Renders nothing when there is nothing to say.
 */
@Component({
  selector: 'app-ticket-tier-visibility-warnings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {class: 'block space-y-2 empty:hidden'},
  template: `
    @for (warning of warnings(); track warning.id) {
      <p
        data-testid="ticket-tier-visibility-warning"
        [attr.data-warning]="warning.id"
        class="border-l-2 border-warning pl-2.5 font-mono text-2xs text-foreground dark:text-warning"
      >
        {{ warning.message }}
      </p>
    }
  `,
})
export class TicketTierVisibilityWarningsComponent {
  readonly eventVisibility = input.required<EventVisibility>();
  readonly tiers =
    input.required<
      readonly Pick<TicketTierDraft, 'visibility' | 'salesStopped'>[]
    >();

  protected readonly warnings = computed(() =>
    ticketTierVisibilityWarnings(this.eventVisibility(), this.tiers()),
  );
}
