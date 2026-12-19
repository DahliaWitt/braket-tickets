import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {beforeEach, describe, expect, it} from 'vitest';
import {type TicketTierValidationError} from '@shared/domain/ticket-tier';
import {type EventVisibility} from '@shared/domain/event-visibility';
import {
  createBlankTicketTierDraft,
  type TicketTierDraft,
} from '../event-editor.form-model';
import {
  EventTicketTierFormComponent,
  type TicketTierFormField,
} from './ticket-tier-form.component';
import {EventTicketTierFormHarness} from './ticket-tier-form.component.harness';

@Component({
  imports: [EventTicketTierFormComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-event-ticket-tier-form
      [tier]="tier()"
      label="Supporter"
      [error]="error()"
      [soldCount]="soldCount()"
      [canDelete]="canDelete()"
      [deleteBlockedReason]="deleteBlockedReason()"
      [nameSuggestions]="suggestions"
      [totalTickets]="totalTickets()"
      [eventVisibility]="eventVisibility()"
      [touched]="touched()"
      [revealErrors]="revealErrors()"
      inputClasses="input"
      errorClasses="input-error"
      (tierChange)="tier.set($event)"
      (fieldTouched)="touch($event)"
      (deleteTier)="deleted = deleted + 1"
      (done)="doneCount = doneCount + 1"
    />
  `,
})
class HostComponent {
  readonly tier = signal<TicketTierDraft>({
    ...createBlankTicketTierDraft(),
    name: 'Supporter',
    pricingKind: 'range',
    minPrice: '60',
  });
  readonly error = signal<TicketTierValidationError | null>(null);
  readonly soldCount = signal<number | null>(12);
  readonly canDelete = signal(false);
  readonly deleteBlockedReason = signal<string | null>(null);
  readonly totalTickets = signal<number | null>(100);
  readonly eventVisibility = signal<EventVisibility>('public');
  readonly touched = signal<ReadonlySet<TicketTierFormField>>(new Set());
  readonly revealErrors = signal(false);
  readonly suggestions = ['General', 'Door'];
  deleted = 0;
  doneCount = 0;

  touch(field: TicketTierFormField): void {
    this.touched.update((fields) => new Set(fields).add(field));
  }
}

describe('EventTicketTierFormComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let form: EventTicketTierFormHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    form = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventTicketTierFormHarness,
    );
    await fixture.whenStable();
  });

  it('offers suggested names only while the name is blank', async () => {
    expect(await form.getNameSuggestions()).toEqual([]);
    await form.setName('');
    expect(await form.getNameSuggestions()).toEqual(['General', 'Door']);
    await form.pickNameSuggestion('General');
    expect(host.tier().name).toBe('General');
  });

  it('puts focus back in the name after a suggestion, since the chips go away', async () => {
    await form.setName('');
    await form.pickNameSuggestion('Door');
    await fixture.whenStable();

    expect(await form.getNameSuggestions()).toEqual([]);
    expect(await form.isNameFocused()).toBe(true);
  });

  describe('buyers pay', () => {
    it('summarises a valid price in plain language', async () => {
      expect(await form.getBuyersPayText()).toBe('$60.00 or more');
      expect(await form.isBuyersPayError()).toBe(false);
    });

    it('takes an optional default and says where checkout starts', async () => {
      expect(await form.getDefaultPrice()).toBe('');
      await form.setDefaultPrice('80');
      expect(host.tier().defaultPrice).toBe('80');
      expect(await form.getBuyersPayText()).toBe(
        '$60.00 or more, starts at $80.00',
      );
    });

    it('explains an incomplete price without the error colour when another problem is reported', async () => {
      host.error.set({
        index: 0,
        field: 'name',
        message: 'Tier name is required',
      });
      host.revealErrors.set(true);
      await form.setMinPrice('');
      expect(await form.getBuyersPayText()).toBe('Enter a minimum');
      expect(await form.isBuyersPayError()).toBe(false);
      expect(await form.getErrorText()).toBe('Tier name is required');
    });

    it('shows the reported pricing problem in the error colour', async () => {
      host.error.set({
        index: 0,
        field: 'pricing',
        message: 'Maximum must be greater than the minimum',
      });
      await form.setMaxPrice('10');
      expect(await form.getBuyersPayText()).toBe(
        'Maximum must be greater than the minimum',
      );
      expect(await form.isBuyersPayError()).toBe(true);
    });
  });

  describe('pricing errors', () => {
    it('marks only the amount that is wrong and points it at the message', async () => {
      host.error.set({
        index: 0,
        field: 'pricing',
        message: 'Maximum must be greater than the minimum',
      });
      await form.setMaxPrice('10');

      expect(await form.isFieldInvalid('max')).toBe(true);
      expect(await form.isFieldInvalid('min')).toBe(false);
      expect(await form.isFieldInvalid('default')).toBe(false);
      expect(await form.getFieldDescription('max')).toBe(
        'Maximum must be greater than the minimum',
      );
      expect(await form.getFieldDescription('min')).toBeNull();
    });

    it('puts an unreadable default on the default input', async () => {
      host.error.set({
        index: 0,
        field: 'pricing',
        message: 'Use a dollar amount like 20 or 20.00',
      });
      await form.setDefaultPrice('1e2');

      expect(await form.isFieldInvalid('default')).toBe(true);
      expect(await form.isFieldInvalid('min')).toBe(false);
      expect(await form.isFieldInvalid('max')).toBe(false);
    });

    it('describes every amount with the buyers-pay line while nothing is wrong', async () => {
      expect(await form.getFieldDescription('min')).toBe(
        'buyers pay: $60.00 or more',
      );
      expect(await form.isFieldInvalid('min')).toBe(false);
    });

    it('marks a wrong fixed price', async () => {
      await form.setPricingKind('fixed');
      host.error.set({
        index: 0,
        field: 'pricing',
        message: 'Price cannot be negative',
      });
      await form.setPrice('-1');

      expect(await form.isFieldInvalid('price')).toBe(true);
      expect(await form.getFieldDescription('price')).toBe(
        'Price cannot be negative',
      );
    });
  });

  describe('quiet errors', () => {
    beforeEach(async () => {
      host.error.set({
        index: 0,
        field: 'name',
        message: 'Tier name is required',
      });
      await fixture.whenStable();
    });

    it('holds an error back until its field is left', async () => {
      expect(await form.getErrorText()).toBeNull();
      expect(await form.isFieldInvalid('name')).toBe(false);

      await form.touchField('name');
      expect(host.touched().has('name')).toBe(true);
      expect(await form.getErrorText()).toBe('Tier name is required');
      expect(await form.isFieldInvalid('name')).toBe(true);
    });

    it('does not count leaving another field', async () => {
      await form.touchField('limit');
      expect(await form.getErrorText()).toBeNull();
    });

    it('shows every error once the page reveals them', async () => {
      host.revealErrors.set(true);
      await fixture.whenStable();
      expect(await form.getErrorText()).toBe('Tier name is required');
    });

    it('keeps a blank price quiet on a new tier', async () => {
      host.error.set({index: 0, field: 'pricing', message: 'Enter a minimum'});
      host.tier.update((tier) => ({...tier, minPrice: ''}));
      await fixture.whenStable();

      expect(await form.isBuyersPayError()).toBe(false);
      expect(await form.isFieldInvalid('min')).toBe(false);

      await form.touchField('min');
      expect(await form.isBuyersPayError()).toBe(true);
      expect(await form.isFieldInvalid('min')).toBe(true);
    });
  });

  describe('layout', () => {
    it('puts the price before the tier limit in both pricing modes', async () => {
      expect(await form.getAmountFieldOrder()).toEqual([
        'min',
        'default',
        'max',
        'limit',
      ]);
      await form.setPricingKind('fixed');
      expect(await form.getAmountFieldOrder()).toEqual(['price', 'limit']);
    });
  });

  describe('sales', () => {
    it('shows the sold count, with a bar once the tier has a limit', async () => {
      expect(await form.getSalesLabel()).toBe('on sale');
      expect(await form.getSoldText()).toBe('12 sold');
      expect(await form.getSoldProgress()).toBeNull();
      expect(await form.getSalesHelpText()).toBeNull();

      await form.setLimit('50');
      expect(await form.getSoldText()).toBe('12 of 50 sold');
      expect(await form.getSoldProgress()).toBe(24);
    });

    it('explains a sold-out tier', async () => {
      await form.setLimit('12');
      expect(await form.getSoldText()).toBe('12 of 12 sold');
      expect(await form.getSalesHelpText()).toBe(
        'sold out at its limit. raise the limit to sell more.',
      );
    });

    it('stops and resumes sales', async () => {
      await form.setSalesStopped(true);
      expect(host.tier().salesStopped).toBe(true);
      expect(await form.getSalesLabel()).toBe('on sale');
      expect(await form.getSalesHelpText()).toBe(
        'sales stopped. buyers see this tier as unavailable. tickets already sold stay valid.',
      );

      await form.setSalesStopped(false);
      expect(host.tier().salesStopped).toBe(false);
      expect(await form.getSalesHelpText()).toBeNull();
    });
  });

  describe('tier limit warnings', () => {
    it('warns when the limit is above total tickets, without blocking', async () => {
      await form.setLimit('150');
      expect(await form.getLimitWarnings()).toEqual([
        "tier limit is above the event's 100 total tickets. the event sells out first.",
      ]);
      expect(await form.getFieldDescription('limit')).toBe(
        "tier limit is above the event's 100 total tickets. the event sells out first.",
      );
      expect(await form.isFieldInvalid('limit')).toBe(false);
      expect(host.tier().limit).toBe('150');
    });

    it('stays quiet for a limit that fits, or with no known capacity', async () => {
      await form.setLimit('50');
      expect(await form.getLimitWarnings()).toEqual([]);
      expect(await form.getFieldDescription('limit')).toBeNull();

      host.totalTickets.set(null);
      await form.setLimit('500');
      expect(await form.getLimitWarnings()).toEqual([]);
    });
  });

  it('names each switch with its visible label, in both states (WCAG 2.5.3)', async () => {
    await form.setSalesStopped(true);
    await form.setSubtextEnabled(false);
    expect(await form.getSalesSwitchName()).toBe(await form.getSalesLabel());
    expect(await form.getSalesLabel()).toBe('on sale');
    expect(await form.getSubtextSwitchName()).toBe(
      await form.getSubtextLabel(),
    );
    expect(await form.getSubtextLabel()).toBe(
      'show subtext under the tier name',
    );

    await form.setSalesStopped(false);
    await form.setSubtextEnabled(true);
    expect(await form.getSalesSwitchName()).toBe('on sale');
    expect(await form.getSubtextSwitchName()).toBe(
      'show subtext under the tier name',
    );
  });

  describe('at checkout', () => {
    it('counts subtext characters against the limit while the subtext is on', async () => {
      expect(await form.getSubtextCount()).toBeNull();

      await form.setDescription('Help us make events sustainable');
      expect(await form.getSubtextCount()).toBe('31 / 200');
      expect(host.tier()).toMatchObject({
        showDescription: true,
        description: 'Help us make events sustainable',
      });
    });

    it('reveals the details on request, and shows them when filled', async () => {
      expect(await form.isDetailsShown()).toBe(false);
      expect(await form.getDetails()).toBe('');

      await form.revealDetails();
      expect(await form.isDetailsShown()).toBe(true);

      await form.setDetails('No perks, just thanks.');
      expect(host.tier().details).toBe('No perks, just thanks.');
    });

    it('counts details characters against the limit', async () => {
      await form.revealDetails();
      expect(await form.getDetailsCount()).toBe('0 / 500');

      await form.setDetails('No perks, just thanks.');
      expect(await form.getDetailsCount()).toBe('22 / 500');
      expect(await form.getFieldDescription('details')).toBe('22 / 500');
    });

    it('shows filled details straight away', async () => {
      host.tier.update((tier) => ({...tier, details: 'Already written.'}));
      await fixture.whenStable();
      expect(await form.isDetailsShown()).toBe(true);
      expect(await form.getDetails()).toBe('Already written.');
    });

    it('keeps filled details open when the organizer clears them', async () => {
      host.tier.update((tier) => ({...tier, details: 'Already written.'}));
      await fixture.whenStable();

      await form.setDetails('');
      expect(host.tier().details).toBe('');
      expect(await form.isDetailsShown()).toBe(true);
    });
  });

  describe('footer', () => {
    it('offers delete only when allowed', async () => {
      expect(await form.isDeleteOffered()).toBe(false);
      await expect(form.remove()).rejects.toThrow('no delete control');

      host.canDelete.set(true);
      await fixture.whenStable();
      await form.remove();
      expect(host.deleted).toBe(1);
    });

    it('names delete with its visible label and the tier (WCAG 2.5.3)', async () => {
      host.canDelete.set(true);
      await fixture.whenStable();
      expect(await form.getDeleteLabel()).toBe('delete tier Supporter');
    });

    it('says why a tier cannot be deleted', async () => {
      host.deleteBlockedReason.set(
        'this tier may have tickets or checkouts in progress, so it cannot be deleted. stop its sales instead.',
      );
      await fixture.whenStable();
      expect(await form.isDeleteOffered()).toBe(false);
      expect(await form.getDeleteBlockedReason()).toBe(
        'this tier may have tickets or checkouts in progress, so it cannot be deleted. stop its sales instead.',
      );
    });

    it('emits done', async () => {
      await form.done();
      expect(host.doneCount).toBe(1);
    });
  });

  describe('visibility', () => {
    const VETTED = 'signed-in vetted users';

    it('defaults to following the event and offers three choices', async () => {
      const choices = await form.getVisibilityChoices();
      expect(choices.map((choice) => choice.label)).toEqual([
        'follows the event',
        'vetted only',
        'vetted only, hidden',
      ]);
      expect(await form.getVisibility()).toBe('public');
      expect(host.tier().visibility).toBe('public');
    });

    it('emits each choice and shows it checked', async () => {
      for (const value of ['public_viewable', 'private', 'public'] as const) {
        await form.setVisibility(value);
        expect(host.tier().visibility).toBe(value);
        expect(await form.getVisibility()).toBe(value);
      }
    });

    it('says who views and buys each choice on a public event', async () => {
      const choices = await form.getVisibilityChoices();
      expect(choices.map((choice) => choice.audience)).toEqual([
        'view: anyone buy: anyone',
        `view: anyone buy: ${VETTED}`,
        `view: ${VETTED} buy: ${VETTED}`,
      ]);
      expect(choices.map((choice) => choice.moot)).toEqual([
        false,
        false,
        false,
      ]);
      expect(choices.map((choice) => choice.description)).toEqual([
        'no extra limit. whoever can see and buy the event can see and buy this tier.',
        'everyone who sees the event sees this tier, but only vetted users can buy it. everyone else sees it locked.',
        'only vetted users see this tier or buy it. it does not show up for anyone else.',
      ]);
      expect(await form.getVisibilityContext()).toBe(
        'this event is public: anyone sees it and anyone can buy, guests included.',
      );
    });

    it('on a publicly viewable event, marks vetted only as having no effect', async () => {
      host.eventVisibility.set('public_viewable');
      await fixture.whenStable();
      const choices = await form.getVisibilityChoices();
      expect(choices.map((choice) => choice.moot)).toEqual([
        false,
        true,
        false,
      ]);
      expect(choices[0].audience).toBe(`view: anyone buy: ${VETTED}`);
      // Nobody sees a lock here: the event's own vetting gate applies.
      expect(choices[1].description).toBe(
        'everyone who sees the event sees this tier, but only vetted users can buy it.',
      );
      expect(await form.getVisibilityContext()).toBe(
        'this event is publicly viewable: anyone sees it, but only vetted users can buy. "vetted only" adds nothing here; "vetted only, hidden" keeps this tier out of sight for everyone else.',
      );
    });

    it('explains a moot choice once, in the context, not again under each choice', async () => {
      host.eventVisibility.set('private');
      await fixture.whenStable();
      const context = await form.getVisibilityContext();
      for (const choice of await form.getVisibilityChoices()) {
        expect(choice.description).not.toContain('no effect');
        expect(context).not.toContain(choice.description);
      }
      expect(context.match(/changes nothing/g)).toHaveLength(1);
    });

    it('on a private event, says the setting changes nothing yet but still takes it', async () => {
      host.eventVisibility.set('private');
      await fixture.whenStable();
      const choices = await form.getVisibilityChoices();
      expect(choices.map((choice) => choice.moot)).toEqual([false, true, true]);
      // Nobody else sees a private event, so nobody sees a lock either.
      expect(choices[1].description).toBe(
        'everyone who sees the event sees this tier, but only vetted users can buy it.',
      );
      expect(
        choices.every(
          (choice) => choice.audience === `view: ${VETTED} buy: ${VETTED}`,
        ),
      ).toBe(true);
      expect(await form.getVisibilityContext()).toBe(
        'this event is private, so only vetted users see it or buy from it, and a tier setting changes nothing for now. what you pick is saved and starts to apply if you make the event publicly viewable or public under who can buy.',
      );

      await form.setVisibility('private');
      expect(host.tier().visibility).toBe('private');
    });

    it('updates its copy live when the event visibility changes', async () => {
      await form.setVisibility('public_viewable');
      host.eventVisibility.set('public_viewable');
      await fixture.whenStable();
      expect((await form.getVisibilityChoices())[1].moot).toBe(true);
      host.eventVisibility.set('public');
      await fixture.whenStable();
      expect((await form.getVisibilityChoices())[1].moot).toBe(false);
      expect((await form.getVisibilityChoices())[1].description).toContain(
        'everyone else sees it locked.',
      );
      expect(await form.getVisibility()).toBe('public_viewable');
    });

    it('notes that tickets already sold stay valid once a sold tier is narrowed', async () => {
      expect(await form.getVisibilityContext()).not.toContain('already sold');
      await form.setVisibility('private');
      expect(await form.getVisibilityContext()).toContain(
        'the 12 tickets already sold stay valid.',
      );
      host.soldCount.set(1);
      await fixture.whenStable();
      expect(await form.getVisibilityContext()).toContain(
        'the ticket already sold stays valid.',
      );
      host.eventVisibility.set('private');
      await fixture.whenStable();
      expect(await form.getVisibilityContext()).not.toContain('already sold');
    });

    it('is a labelled radio group, described by the event context', async () => {
      const a11y = await form.getVisibilityGroupA11y();
      expect(a11y.name).toBe('Supporter visibility');
      expect(a11y.description).toContain('this event is public');
      expect(a11y.radioNames).toHaveLength(3);
      expect(new Set(a11y.radioNames).size).toBe(1);
      expect(a11y.radiosDescribed).toBe(true);
    });
  });
});
